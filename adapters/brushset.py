"""Read data-only Procreate archives from stdin. Never extract a pathname or unarchive objects."""
import base64
import io
import json
import math
import plistlib
import re
import sys
import zipfile

M = 1024 * 1024

def check(value):
    if not value:
        raise ValueError("invalid brushset")

def run():
    payload = sys.stdin.buffer.read(64 * M + 1)
    check(len(payload) <= 64 * M)
    z = zipfile.ZipFile(io.BytesIO(payload))
    entries = z.infolist()
    check(len(entries) <= 8192 and sum(i.file_size for i in entries) <= 512 * M)
    names = {i.filename for i in entries}
    check(len(names) == len(entries))
    for i in entries:
        check(i.orig_filename == i.filename and not i.flag_bits & 1)
        check(not re.search(r"(^[/\\]|\\|:|(?:^|/)\.\.(?:/|$))", i.filename))
        check(i.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED))

    def blob(path, limit):
        info = z.getinfo(path)
        check(0 < info.file_size <= limit)
        with z.open(info) as stream:
            data = stream.read(limit + 1)
        check(len(data) == info.file_size)
        return data

    def plist(path):
        data = blob(path, M)
        check(data.startswith((b"bplist00", b"<?xml", b"<plist")))
        d = plistlib.loads(data)
        check(isinstance(d, dict))
        return d

    def title(text):
        check(isinstance(text, str) and 0 < len(text.strip()) <= 128)
        return text.strip()

    index = plist("brushset.plist")
    ids = index["brushes"]
    check(isinstance(ids, list) and 0 < len(ids) <= 2048 and len(set(ids)) == len(ids))
    selected = set(map(int,sys.argv[1:]))
    check(len(selected) <= 8)
    items = []
    total = 0
    for pos, key in enumerate(ids):
        check(re.fullmatch("[A-Za-z0-9_-]{1,80}",key))
        prefix = key + "/"
        path = prefix + "Brush.archive"
        total += z.getinfo(path).file_size
        check(total <= 24*M)
        obj = plist(path)
        pool = obj["$objects"]
        check(isinstance(pool,list) and 2 <= len(pool) <= 8192)
        def lookup(v):
            if isinstance(v,plistlib.UID):
                check(v.data < len(pool))
                return pool[v.data]
            return v
        b = lookup(obj.get("$top",{}).get("root",pool[1]))
        check(isinstance(b, dict))
        row = {"name":title(lookup(b["name"]))}
        for short,k in (("bundled","bundledShapePath"),("paper","bundledGrainPath")):
            text = lookup(b.get(k))
            row[short] = text if isinstance(text,str) and len(text)<=120 else ""
        for k in ("pencilTaperStartLength","pencilTaperEndLength","pencilTaperSize","plotSpacing","shapeScatter","dynamicsPressureSize","dynamicsPressureOpacity","paintOpacity","dynamicsGlazeFlow","textureInverted","shapeInverted"):
            num = b.get(k)
            if isinstance(num,(float,int)) and math.isfinite(num):
                row[k] = max(0,min(1,num))
        for part,tail in (("thumb","QuickLook/Thumbnail.png"),("shape","Shape.png"),("grain","Grain.png")):
            name=prefix+tail
            row[part] = name in names
            if pos in selected and name in names:
                total += z.getinfo(name).file_size
                check(total <= 24*M)
                row[part+"Data"]=base64.b64encode(blob(name,8*M)).decode("ascii")
        items.append(row)
    print(json.dumps({"group":title(index.get("name","Brushset")), "items":items},ensure_ascii=True))

if __name__ == "__main__":
    try:
        run()
    except Exception:
        sys.exit(2)
