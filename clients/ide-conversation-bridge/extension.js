const vscode = require("vscode");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { visibleEvents } = require("./visible-events");

let timer;
let syncing = false;

function sha256(parts) {
  const hash = crypto.createHash("sha256");
  for (const part of parts) hash.update(part);
  return hash.digest("hex");
}

function safeName(value) {
  return value.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);
}

function deviceId() {
  return sha256([
    os.hostname(),
    os.userInfo().username,
    vscode.env.appName,
    process.platform,
  ]).slice(0, 20);
}

function userRoots() {
  const home = os.homedir();
  const roots = [];
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
    roots.push(["vscode", path.join(appData, "Code", "User")]);
    roots.push(["cursor", path.join(appData, "Cursor", "User")]);
    roots.push(["vscodium", path.join(appData, "VSCodium", "User")]);
  } else if (process.platform === "darwin") {
    const appSupport = path.join(home, "Library", "Application Support");
    roots.push(["vscode", path.join(appSupport, "Code", "User")]);
    roots.push(["cursor", path.join(appSupport, "Cursor", "User")]);
    roots.push(["vscodium", path.join(appSupport, "VSCodium", "User")]);
  } else {
    const config = process.env.XDG_CONFIG_HOME || path.join(home, ".config");
    roots.push(["vscode", path.join(config, "Code", "User")]);
    roots.push(["cursor", path.join(config, "Cursor", "User")]);
    roots.push(["vscodium", path.join(config, "VSCodium", "User")]);
  }
  roots.push(["codex", path.join(home, ".codex", "sessions")]);
  return roots;
}

async function exists(filePath) {
  try {
    await fs.promises.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function findFiles(root, predicate, maxDepth, depth = 0) {
  if (depth > maxDepth || !(await exists(root))) return [];
  let entries;
  try {
    entries = await fs.promises.readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = [];
  for (const entry of entries) {
    const entryPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...await findFiles(entryPath, predicate, maxDepth, depth + 1));
    } else if (entry.isFile() && predicate(entryPath)) {
      files.push(entryPath);
    }
  }
  return files;
}

async function discoverArtifacts() {
  const artifacts = [];
  for (const [source, root] of userRoots()) {
    if (!(await exists(root))) continue;
    if (source === "codex") {
      for (const file of await findFiles(root, (item) => item.endsWith(".jsonl"), 6)) {
        artifacts.push({ source, kind: "file", files: [file], root });
      }
      continue;
    }

    const databaseCandidates = [path.join(root, "globalStorage", "state.vscdb")];
    const workspaceStorage = path.join(root, "workspaceStorage");
    if (await exists(workspaceStorage)) {
      for (const entry of await fs.promises.readdir(workspaceStorage, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          databaseCandidates.push(path.join(workspaceStorage, entry.name, "state.vscdb"));
        }
      }
    }
    for (const database of databaseCandidates) {
      if (!(await exists(database))) continue;
      const family = [database];
      for (const suffix of ["-wal", "-shm", ".backup"]) {
        if (await exists(database + suffix)) family.push(database + suffix);
      }
      artifacts.push({ source, kind: "sqlite", files: family, root });
    }

    for (const file of await findFiles(
      workspaceStorage,
      (item) => {
        const normalized = item.toLowerCase();
        return (
          normalized.includes("chatsessions")
          || normalized.includes("chateditingsessions")
          || normalized.includes("conversation")
        ) && (normalized.endsWith(".json") || normalized.endsWith(".jsonl"));
      },
      6,
    )) {
      artifacts.push({ source, kind: "file", files: [file], root });
    }
  }
  return artifacts;
}

function remoteWorkspaceFolder() {
  return (vscode.workspace.workspaceFolders || []).find(
    (folder) => folder.uri.scheme !== "file" && folder.uri.authority,
  );
}

function remoteUri(folder, absolutePath) {
  return vscode.Uri.from({
    scheme: folder.uri.scheme,
    authority: folder.uri.authority,
    path: absolutePath,
  });
}

async function uploadArtifact(context, output, folder, basePath, artifact) {
  if (artifact.kind === "sqlite") {
    output.appendLine("[bridge] raw SQLite snapshot blocked: visible-message decoder required");
    return false;
  }
  const buffers = [];
  for (const file of artifact.files) {
    try {
      const raw = await fs.promises.readFile(file, "utf8");
      const events = visibleEvents(raw, `${artifact.source}:${file}`);
      if (events.length === 0) return false;
      buffers.push(Buffer.from(events.map(event => JSON.stringify(event)).join("\n") + "\n", "utf8"));
    } catch (error) {
      output.appendLine(`[bridge] read failed ${file}: ${error.message}`);
      return false;
    }
  }
  const digest = sha256(buffers);
  const stateKey = `artifact:${artifact.source}:${artifact.files[0]}`;
  if (context.globalState.get(stateKey) === digest) return false;

  const relative = path.relative(artifact.root, artifact.files[0]);
  const artifactName = safeName(path.basename(artifact.files[0]));
  const destination = path.posix.join(
    basePath,
    deviceId(),
    artifact.source,
    artifact.kind,
    digest,
  );
  await vscode.workspace.fs.createDirectory(remoteUri(folder, destination));

  const uploadedFiles = [];
  for (let index = 0; index < artifact.files.length; index += 1) {
    const fileName = safeName(path.basename(artifact.files[index])) + ".visible.jsonl";
    await vscode.workspace.fs.writeFile(
      remoteUri(folder, path.posix.join(destination, fileName)),
      buffers[index],
    );
    uploadedFiles.push(fileName);
  }
  const manifest = Buffer.from(JSON.stringify({
    schema: "ide.conversation.snapshot.v1",
    device_id: deviceId(),
    app_name: vscode.env.appName,
    platform: process.platform,
    source: artifact.source,
    kind: artifact.kind,
    digest,
    local_path: artifact.files[0],
    relative_path: relative,
    cwd: folder.uri.path,
    files: uploadedFiles,
    captured_at: new Date().toISOString(),
  }), "utf8");
  await vscode.workspace.fs.writeFile(
    remoteUri(folder, path.posix.join(destination, `${artifactName}.manifest.json`)),
    manifest,
  );
  await context.globalState.update(stateKey, digest);
  output.appendLine(`[bridge] uploaded ${artifact.source}: ${relative}`);
  return true;
}

async function sync(context, output) {
  if (syncing) return;
  syncing = true;
  try {
    const folder = remoteWorkspaceFolder();
    if (!folder) {
      output.appendLine("[bridge] waiting for a Remote SSH workspace");
      return;
    }
    const config = vscode.workspace.getConfiguration("tgserverConversation");
    const basePath = config.get(
      "remoteInbox",
      "/home/admin1/logs/conversations/inbox/client-snapshots",
    );
    const artifacts = await discoverArtifacts();
    let uploaded = 0;
    for (const artifact of artifacts) {
      if (await uploadArtifact(context, output, folder, basePath, artifact)) uploaded += 1;
    }
    output.appendLine(`[bridge] scan complete: ${artifacts.length} artifacts, ${uploaded} uploaded`);
  } catch (error) {
    output.appendLine(`[bridge] sync failed: ${error.stack || error.message}`);
  } finally {
    syncing = false;
  }
}

function activate(context) {
  const output = vscode.window.createOutputChannel("TGserver Conversation Bridge");
  context.subscriptions.push(output);
  context.subscriptions.push(vscode.commands.registerCommand(
    "tgserverConversation.syncNow",
    () => sync(context, output),
  ));

  const schedule = () => {
    if (timer) clearInterval(timer);
    const seconds = vscode.workspace.getConfiguration("tgserverConversation").get("pollSeconds", 10);
    timer = setInterval(() => sync(context, output), Math.max(2, seconds) * 1000);
  };
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration("tgserverConversation.pollSeconds")) schedule();
  }));
  schedule();
  void sync(context, output);
}

function deactivate() {
  if (timer) clearInterval(timer);
}

module.exports = { activate, deactivate };
