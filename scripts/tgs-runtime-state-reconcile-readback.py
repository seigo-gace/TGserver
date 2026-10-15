#!/usr/bin/env python3
from __future__ import annotations
import hashlib, json, subprocess
from pathlib import Path

ROOT=Path("/home/admin1/projects/TGserver")
FILES=[".tgs-state/topics.json","storage-registry.json"]
CURRENT="332dd43c9c7a047292fcb90d6ad926befb664bea"

def load_path(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))

def load_git(ref: str, path: str):
    raw=subprocess.check_output(["git","-C",str(ROOT),"show",f"{ref}:{path}"], text=True)
    return json.loads(raw)

def sha(path: Path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def topic_shape(obj):
    out={}
    for project,value in sorted(obj.items()):
        keys=sorted(value.keys()) if isinstance(value,dict) else []
        out[project]={"topic_keys":keys,"count":len(keys)}
    return out

def registry_shape(obj):
    groups={}
    for gid,g in sorted(obj.get("groups",{}).items()):
        groups[gid]={
            "label":g.get("label"),
            "projects":sorted(g.get("projects",[])),
            "capacity":g.get("capacity"),
        }
    projects={}
    for pid,p in sorted(obj.get("projects",{}).items()):
        projects[pid]={
            "name":p.get("name"),
            "storage_group_id":p.get("storage_group_id"),
            "topic_prefix":p.get("topic_prefix"),
            "created_at":p.get("created_at"),
            "assigned_at":p.get("assigned_at"),
        }
    return {"version":obj.get("version"),"groups":groups,"projects":projects}

print("========== GACE_RESULT_BEGIN ==========")
print("PROJECT=G-ACE Development Platform")
print("ACTION=TGS_RUNTIME_STATE_RECONCILE_READBACK")
for rel in FILES:
    live=load_path(ROOT/rel)
    base=load_git("HEAD",rel)
    current=load_git(CURRENT,rel)
    print(f"FILE={rel}")
    print(f"LIVE_SHA256={sha(ROOT/rel)}")
    if rel.endswith("topics.json"):
        ls,bs,cs=topic_shape(live),topic_shape(base),topic_shape(current)
        print("LIVE_PROJECTS="+",".join(sorted(ls)))
        print("BASE_PROJECTS="+",".join(sorted(bs)))
        print("CURRENT_PROJECTS="+",".join(sorted(cs)))
        print("LIVE_TOPIC_COUNTS="+json.dumps({k:v["count"] for k,v in ls.items()},sort_keys=True,separators=(",",":")))
        print("BASE_KEYS_MISSING_FROM_LIVE="+json.dumps({k:sorted(set(v["topic_keys"])-set(ls.get(k,{}).get("topic_keys",[]))) for k,v in bs.items() if set(v["topic_keys"])-set(ls.get(k,{}).get("topic_keys",[]))},sort_keys=True,separators=(",",":")))
        print("LIVE_EXTRA_KEYS="+json.dumps({k:sorted(set(v["topic_keys"])-set(bs.get(k,{}).get("topic_keys",[]))) for k,v in ls.items() if set(v["topic_keys"])-set(bs.get(k,{}).get("topic_keys",[]))},sort_keys=True,separators=(",",":")))
    else:
        ls,bs,cs=registry_shape(live),registry_shape(base),registry_shape(current)
        lp,bp,cp=set(ls["projects"]),set(bs["projects"]),set(cs["projects"])
        print("LIVE_PROJECTS="+",".join(sorted(lp)))
        print("BASE_PROJECTS="+",".join(sorted(bp)))
        print("CURRENT_PROJECTS="+",".join(sorted(cp)))
        print("CURRENT_MISSING_FROM_LIVE="+",".join(sorted(cp-lp)))
        print("LIVE_EXTRA_VS_CURRENT="+",".join(sorted(lp-cp)))
        conflicts=[]
        for pid in sorted(lp & cp):
            if ls["projects"][pid] != cs["projects"][pid]:
                conflicts.append(pid)
        print("PROJECT_FIELD_CONFLICTS="+",".join(conflicts))
        print("LIVE_GROUPS="+",".join(sorted(ls["groups"])))
        print("CURRENT_GROUPS="+",".join(sorted(cs["groups"])))
        print("CURRENT_GROUPS_MISSING_FROM_LIVE="+",".join(sorted(set(cs["groups"])-set(ls["groups"]))))
print("SECRET_VALUE_EXPOSED=NO")
print("MUTATION_PERFORMED=NO")
print("========== GACE_RESULT_END ==========")
