// Only explicit visible messages with occurrence timestamps may leave the PC.
const crypto = require("crypto");
function redactText(text) {
  return text
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, "<REDACTED_PRIVATE_KEY>")
    .replace(/\b\d{8,12}:[A-Za-z0-9_-]{30,}\b/g, "<REDACTED_TELEGRAM_TOKEN>")
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, "Bearer <REDACTED>")
    .replace(/\b(?:ghp_|github_pat_|whsec_)[A-Za-z0-9_]+/g, "<REDACTED>")
    .replace(/((?:api[_-]?key|token|password|passwd|secret|private[_-]?key|credential)["']?\s*[=:]\s*["']?)[^\s"',;]+/gi, "$1<REDACTED>");
}
function visibleEvents(raw, identity) {
  const records = [];
  let input;
  try { input = [JSON.parse(raw)]; }
  catch { input = raw.split("\n").flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } }); }
  let occurrence = 0;
  function visit(event) {
    if (!event || typeof event !== "object") return;
    if (Array.isArray(event)) { event.forEach(visit); return; }
    const message = event.type === "response_item" ? event.payload : event;
    if (message && ["user", "assistant"].includes(message.role)) {
      occurrence++;
      if (message.channel === "analysis" || message.reasoning || message.analysis) return;
      const timestamp = event.timestamp ?? message.timestamp ?? message.created_at;
      if (typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp))) return;
      const text = typeof message.text === "string" ? message.text : typeof message.content === "string" ? message.content
        : Array.isArray(message.content) ? message.content.filter(part => ["text", "input_text", "output_text"].includes(part.type)).map(part => part.text ?? part.input_text ?? part.output_text ?? "").join("\n") : "";
      if (!text) return;
      const clean = redactText(text);
      const eventId = crypto.createHash("sha256").update(`${identity}|${occurrence}|${timestamp}|${message.role}|${clean}`).digest("hex");
      records.push({ type: "response_item", event_id: eventId, timestamp, payload: {
        type: "message", role: message.role, channel: message.role === "assistant" ? "final" : undefined,
        content: [{ type: "text", text: clean }],
      } });
      return;
    }
    // Recognized message containers only; never recursively concatenate arbitrary state.
    if (Array.isArray(event.messages)) event.messages.forEach(visit);
  }
  input.forEach(visit);
  return records;
}
module.exports = { redactText, visibleEvents };
