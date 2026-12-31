"""Collect the names of all headphones measured on Squiglink into web/phones.txt.

The list holds names and addresses only. The page fetches a measurement from the site of its author
when somebody picks it. Run this again to refresh the list: python tools/phones.py
"""
import concurrent.futures
import json
import pathlib
import urllib.request

EXTRA = [{"username": "ineras", "name": "Ineras", "urlType": "subdomain", "dbs": [{"type": "IEMs", "folder": "/"}]}]
KINDS = {"Headphones": "over", "5128": "5128"}  # everything else is measured like an in-ear


def fetch(url):
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (Fathom list builder)"})
    with urllib.request.urlopen(request, timeout=20) as reply:
        return json.loads(reply.read().decode("utf-8-sig"))


def address(site, folder):
    user = site["username"]
    root = {"root": "https://squig.link", "subdomain": f"https://{user}.squig.link",
            "altDomain": site.get("altDomain", "").rstrip("/")}.get(site.get("urlType"), f"https://squig.link/lab/{user}")
    return root + folder


def entries(phone):
    """Yield (name, file) for each variant, the way the Squiglink page names them."""
    if isinstance(phone, str):
        yield phone, phone
        return
    name, files = str(phone.get("name", "")), phone.get("file", phone.get("name", ""))
    if isinstance(files, str):
        yield f"{name} {phone['suffix']}" if isinstance(phone.get("suffix"), str) else name, files
        return
    suffixes = phone.get("suffix") or []
    for i, file in enumerate(files):
        if i < len(suffixes):
            yield f"{name} {suffixes[i]}", file
        elif phone.get("prefix"):
            yield f"{name} {str(file).replace(str(phone['prefix']), '')}", file
        else:
            yield name if i == 0 else f"{name} ({file})", file


def section(job):
    site, base = job[0], address(job[0], job[1]["folder"])
    try:
        brands = fetch(base + "data/phone_book.json")
    except Exception as error:  # a site may be gone, the rest still counts
        print("left out", base, error)
        return []
    lines = [f"@{base}\t{site['name']}\t{KINDS.get(job[1]['type'], 'in')}"]
    for brand in brands:
        if not isinstance(brand, dict) or not brand.get("phones"):
            continue
        title = " ".join(str(brand.get("name", "")).split())
        lines.append("#" + title)
        for phone in brand["phones"]:
            for name, file in entries(phone):
                name, file = " ".join(str(name).split()), str(file)
                if not file or any(c in file for c in "\t\r\n"):
                    continue
                lines.append(name if file == f"{title} {name}" else f"{name}\t{file}")
    return lines


sites = fetch("https://squig.link/squigsites.json")
sites += [s for s in EXTRA if s["username"] not in {x["username"] for x in sites}]
with concurrent.futures.ThreadPoolExecutor(8) as pool:
    parts = list(pool.map(section, [(s, d) for s in sites for d in s["dbs"]]))
lines = [line for part in parts for line in part]
target = pathlib.Path(__file__).parents[1] / "web" / "phones.txt"
target.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
print(sum(line[0] not in "@#" for line in lines), "names,", target.stat().st_size, "bytes")
