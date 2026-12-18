"""Take the README screenshots (docs/screenshots/) from a fresh rustycloud.

Fills a new server with demo files (photos, PDFs and notes rendered by the browser itself), a
demo administrator and three more accounts, then saves six screenshots at SCALE times their CSS
pixel size (default 2, so they stay sharp on high-density screens).

    RUSTYCLOUD_DATA_DIR=/tmp/rc-shots RUSTYCLOUD_LISTEN=127.0.0.1:8097 rustycloud serve
    python3 scripts/readme-screenshots.py http://127.0.0.1:8097 \
        "$(cat /tmp/rc-shots/setup-token)" docs/screenshots 2

Needs Python with Playwright and its Chromium. Pass "" as the token to sign in to a server
this script already set up.
"""
import base64
import os
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = sys.argv[1].rstrip("/")
TOKEN = sys.argv[2]
OUT = Path(sys.argv[3]); OUT.mkdir(parents=True, exist_ok=True)
SCALE = float(sys.argv[4]) if len(sys.argv) > 4 else 2
USER, PASSWORD = "alex", "demo-password-123"

# ---- demo content ------------------------------------------------------------------------
PHOTOS = [  # name, sky top, sky bottom, sun, far hills, near hills
    ("Sunrise over the bay.jpg", "#f6d365", "#fda085", "#fff4d6", "#c06c84", "#6c5b7b"),
    ("Mountain lake.jpg", "#89c4f4", "#d6eaf8", "#ffffff", "#5d8aa8", "#2e4a62"),
    ("Desert evening.jpg", "#ff9a8b", "#ff6a88", "#ffe29f", "#b5651d", "#7b3f00"),
    ("Forest morning.jpg", "#a8e063", "#e0f7c8", "#fffbe0", "#56ab2f", "#2d5016"),
    ("Night sky.jpg", "#0f2027", "#2c5364", "#e8e8e8", "#203a43", "#0b1418"),
    ("Autumn hills.jpg", "#f7971e", "#ffd200", "#fff7d1", "#c0392b", "#6e2c00"),
    ("Coastline.jpg", "#43cea2", "#a8e6cf", "#ffffff", "#185a9d", "#0d3559"),
    ("Lavender field.jpg", "#c471f5", "#fa71cd", "#fff0fb", "#7f53ac", "#3b2667"),
]


def landscape_html(top, bottom, sun, far, near):
    return f"""<html><body style="margin:0">
<div style="position:relative;width:1600px;height:1067px;overflow:hidden;
            background:linear-gradient({top},{bottom})">
  <div style="position:absolute;left:62%;top:18%;width:190px;height:190px;border-radius:50%;
              background:{sun};box-shadow:0 0 120px 40px {sun}88"></div>
  <div style="position:absolute;inset:0;background:{far};
              clip-path:polygon(0 70%,14% 52%,30% 64%,48% 44%,66% 60%,82% 48%,100% 62%,100% 100%,0 100%)"></div>
  <div style="position:absolute;inset:0;background:{near};
              clip-path:polygon(0 84%,20% 72%,38% 82%,58% 70%,78% 80%,100% 74%,100% 100%,0 100%)"></div>
</div></body></html>"""


def pdf_html(title, body):
    return f"""<html><body style="font-family:sans-serif;margin:60px;color:#222">
<h1 style="font-size:28px">{title}</h1>{body}</body></html>"""


TRIP_MD = """# Trip to Lisbon

Five days in **Lisbon** at the end of May.

## Plan

- [x] Book flights
- [x] Book the flat in Alfama
- [ ] Tickets for the Gulbenkian museum
- [ ] Day trip to Sintra

## Places to eat

| Place | Area | Notes |
|---|---|---|
| Taberna da Rua | Baixa | Grilled sardines |
| Café Mira | Príncipe Real | Breakfast, opens at 8 |
| Mercado | Cais do Sodré | Many small stalls |

> Tram 28 is crowded after 10 am: take it early, or walk.

## Packing

1. Comfortable shoes: the streets are steep
2. A light jacket for the evenings
3. Phone charger and adapter
"""

GROCERIES = """Groceries
---------
- oat milk
- eggs (12)
- tomatoes
- basil
- rice
- coffee beans
- olive oil
"""

RECIPE_MD = """# Weeknight tomato pasta

Serves 2, ready in 20 minutes.

## Ingredients

- 200 g spaghetti
- 400 g tomatoes
- 2 cloves of garlic
- olive oil, salt, basil

## Steps

1. Boil the pasta in salted water.
2. Fry the garlic in olive oil, add the chopped tomatoes and cook for 10 minutes.
3. Mix with the pasta and finish with basil.
"""


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


with sync_playwright() as p:
    browser = p.chromium.launch()

    # Render the demo photos and PDFs with the browser itself (no image tools needed).
    maker = browser.new_page(viewport={"width": 1600, "height": 1067})
    photos = []
    for name, *colors in PHOTOS:
        maker.set_content(landscape_html(*colors))
        photos.append((name, maker.screenshot(type="jpeg", quality=82)))
    pdfs = []
    for name, title, body in [
        ("Annual report 2026.pdf", "Annual report 2026",
         "<p>Revenue grew 12% over the year.</p>" + "<p>Lorem ipsum dolor sit amet.</p>" * 20),
        ("Lease agreement.pdf", "Lease agreement", "<p>Between the landlord and the tenant.</p>" * 25),
        ("Budget 2026.pdf", "Household budget 2026", "<p>Rent, groceries, transport, savings.</p>" * 25),
    ]:
        maker.set_content(pdf_html(title, body))
        pdfs.append((name, maker.pdf(format="A4")))
    maker.close()

    def new_ctx(width, height, scheme, mobile=False):
        return browser.new_context(
            viewport={"width": width, "height": height},
            device_scale_factor=SCALE,
            is_mobile=mobile,
            has_touch=mobile,
            color_scheme=scheme,
            service_workers="block",
        )

    # ---- first-run setup and demo files -------------------------------------------------
    ctx = new_ctx(1280, 800, "light")
    page = ctx.new_page()
    if TOKEN:
        page.goto(BASE + "/setup")
        page.get_by_label("Setup token").fill(TOKEN)
        page.get_by_label("Administrator username").fill(USER)
        page.get_by_label("Password", exact=True).fill(PASSWORD)
        page.get_by_label("Repeat password").fill(PASSWORD)
        page.get_by_role("button", name="Create administrator").click()
    else:
        page.goto(BASE + "/login")
        page.get_by_label("Username").fill(USER)
        page.get_by_label("Password").fill(PASSWORD)
        page.get_by_role("button", name="Sign in").click()
    page.wait_for_url("**/files**")

    def api(method, path, json=None):
        status = page.evaluate(
            """async ([m, p, j]) => (await fetch('/api/v1' + p, {method: m,
                 headers: j ? {'Content-Type': 'application/json'} : {},
                 body: j ? JSON.stringify(j) : undefined})).status""",
            [method, path, json],
        )
        assert status < 300, f"{method} {path} -> {status}"

    def upload(path, data: bytes):
        status = page.evaluate(
            """async ([p, d]) => {
                 const bytes = Uint8Array.from(atob(d), c => c.charCodeAt(0));
                 const url = '/api/v1/content/' + p.split('/').map(encodeURIComponent).join('/');
                 return (await fetch(url, {method: 'PUT', body: bytes})).status; }""",
            [path, b64(data)],
        )
        assert status < 300, f"upload {path} -> {status}"

    for folder in ["Documents", "Photos", "Music", "Projects"]:
        api("POST", "/folders", {"path": "/" + folder})
    for name, data in photos:
        upload(f"Photos/{name}", data)
    upload("Documents/Lease agreement.pdf", pdfs[1][1])
    upload("Documents/Budget 2026.pdf", pdfs[2][1])
    upload("Annual report 2026.pdf", pdfs[0][1])
    upload("Trip to Lisbon.md", TRIP_MD.encode())
    upload("Groceries.txt", GROCERIES.encode())
    upload("Tomato pasta.md", RECIPE_MD.encode())
    upload("Holiday video.mp4", os.urandom(3_400_000))
    upload("Backup 2026-11.zip", os.urandom(1_200_000))
    for u in ["sam", "maria", "jo"]:
        api("POST", "/admin/users", {"username": u, "password": PASSWORD, "role": "user",
                                     "quota_bytes": 20_000_000_000})

    def shot(pg, name):
        pg.wait_for_load_state("networkidle")
        pg.wait_for_timeout(600)
        pg.screenshot(path=str(OUT / f"{name}.png"))
        print("saved", OUT / f"{name}.png")

    # ---- desktop, light -------------------------------------------------------------------
    page.goto(BASE + "/files")
    page.get_by_text("Trip to Lisbon.md").wait_for()
    shot(page, "files-light")

    page.goto(BASE + "/files/Photos?view=" + "Mountain%20lake.jpg")
    page.locator("img").last.wait_for()
    shot(page, "viewer")

    page.goto(BASE + "/files?edit=Trip%20to%20Lisbon.md")
    page.get_by_role("button", name="Side by side").click()
    page.get_by_role("region", name="Preview").get_by_role("table").wait_for()
    shot(page, "editor")

    page.goto(BASE + "/admin")
    page.get_by_text("maria").first.wait_for()
    shot(page, "admin")
    state = ctx.storage_state()
    ctx.close()

    # ---- desktop, dark --------------------------------------------------------------------
    ctx = browser.new_context(
        viewport={"width": 1280, "height": 800}, device_scale_factor=SCALE,
        color_scheme="dark", service_workers="block", storage_state=state)
    page = ctx.new_page()
    page.goto(BASE + "/files/Photos")
    page.get_by_text("Coastline.jpg").wait_for()
    shot(page, "files-dark")
    ctx.close()

    # ---- phone ----------------------------------------------------------------------------
    ctx = browser.new_context(
        viewport={"width": 390, "height": 844}, device_scale_factor=SCALE, is_mobile=True,
        has_touch=True, color_scheme="light", service_workers="block", storage_state=state)
    page = ctx.new_page()
    page.goto(BASE + "/files")
    page.get_by_text("Trip to Lisbon.md").wait_for()
    shot(page, "phone-files")
    ctx.close()

    browser.close()
