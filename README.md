# FB Comment Scraper

A production-ready web application that extracts all comments from a public Facebook post and exports them as a CSV file — using **your existing Chrome browser session** (no login required inside the app).

---

## Features

- 🔐 **Uses your Chrome session** — No credential storage, no new logins
- 👁️ **Headful (visible) browser** — Runs Chrome normally, not in stealth headless mode
- 💬 **Full comment expansion** — Recursively clicks "View more comments" and "View replies"
- 📊 **CSV export** — UTF-8 with BOM (Excel-compatible), properly escaped
- 📡 **Real-time progress** — Server-Sent Events stream progress to the UI
- 🔁 **1000+ comments** — Handles large threads via batch scrolling & deduplication
- ⚡ **Robust selectors** — Multiple fallback strategies (ARIA → text → XPath → CSS)

---

## Prerequisites

1. **Node.js** >= 18 — [nodejs.org](https://nodejs.org)
2. **Google Chrome** installed on your machine
3. **Logged into Facebook** in your Chrome browser (default profile)

---

## Setup

```bash
# 1. Install dependencies
npm install

# 2. Install Playwright browser binaries (only needed once)
npx playwright install chrome

# 3. (Optional) Edit .env to point to a different Chrome profile
#    CHROME_USER_DATA_DIR and CHROME_PROFILE

# 4. Start the server
npm start
```

Then open **http://localhost:3000** in your browser.

---

## Usage

1. Open `http://localhost:3000`
2. Paste a Facebook post URL
3. Click **Start Scraping**
4. Chrome will open visibly and navigate to the post
5. Comments will expand automatically
6. Click **Download CSV** when done

---

## CSV Format

| Time | Username | Comment | Profile URL |
|------|----------|---------|-------------|
| 2h   | John Smith | Great product! | https://www.facebook.com/abc |
| Yesterday | Jane Doe | Interested | https://www.facebook.com/xyz |

---

## Configuration (`.env`)

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | Express server port |
| `CHROME_USER_DATA_DIR` | Auto-detected | Chrome user data directory |
| `CHROME_PROFILE` | `Default` | Chrome profile folder name |
| `PAGE_LOAD_TIMEOUT` | `60000` | Page load timeout (ms) |
| `COMMENT_EXPAND_TIMEOUT` | `30000` | Expand operation timeout (ms) |
| `SCROLL_DELAY` | `1500` | Delay between scroll attempts (ms) |
| `MAX_EXPAND_ROUNDS` | `100` | Safety limit on expansion rounds |

---

## Chrome Profile Paths

| OS | Default Path |
|----|-------------|
| Windows | `%LOCALAPPDATA%\Google\Chrome\User Data` |
| macOS | `~/Library/Application Support/Google/Chrome` |
| Linux | `~/.config/google-chrome` |

---

## Project Structure

```
facebook-comment-scraper/
├── frontend/
│   ├── index.html        # Single-page UI
│   ├── style.css         # Dark glassmorphism theme
│   └── script.js         # SSE client & UI logic
├── backend/
│   ├── server.js         # Express entry point
│   ├── routes.js         # API routes (POST /scrape, GET /download)
│   ├── scraper.js        # Playwright scraping engine
│   ├── csvExporter.js    # CSV generation
│   └── utils.js          # Validation, logging, helpers
├── downloads/            # Generated CSV files
├── logs/
│   └── app.log           # Application log
├── .env                  # Configuration
└── package.json
```

---

## API

### `POST /scrape`
Starts a scrape job. Returns a Server-Sent Events stream.

```json
Request:  { "url": "https://www.facebook.com/..." }
SSE Events:
  { "type": "progress", "message": "Opening browser..." }
  { "type": "done", "totalComments": 250, "filename": "facebook_comments_20260630_125455.csv" }
  { "type": "error", "message": "..." }
```

### `GET /download/:filename`
Downloads a previously generated CSV file.

---

## Troubleshooting

| Problem | Solution |
|---------|----------|
| Chrome won't open | Make sure Chrome is installed. Run `npx playwright install chrome`. |
| Not logged into Facebook | Log into Facebook in your Chrome browser first, then restart the server. |
| No comments found | The post may be private or comments may be disabled. |
| Chrome profile not found | Set `CHROME_USER_DATA_DIR` in `.env` manually. |
| Port already in use | Change `PORT` in `.env`. |

---

## Legal

This tool is for **personal analytics use only**. Respect Facebook's Terms of Service. Do not use this to harvest data at scale or for commercial purposes without proper authorization.
