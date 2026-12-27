# Still

A Chrome extension that blocks distracting websites, or makes you wait a few seconds before they open.

![Pause screen](docs/pause.png)

## Install

1. [Download the ZIP](https://github.com/iamArham10/focus-extension/archive/refs/heads/main.zip) and unzip it, or clone this repository.
2. Open `chrome://extensions`. This also works in Chromium, Brave and Edge.
3. Turn on **Developer mode** in the top right.
4. Click **Load unpacked** and pick the unzipped folder, the one with `manifest.json` in it.
5. Choose which sites to block or pause on the setup page that opens.

Keep the folder where it is. Chrome loads the extension from there.

## What it does

- **Block** a site so it doesn't open, or **pause** it so you wait first. Set this from the toolbar for the site you're on, or for whole categories such as social media, video and news.
- **Block short video feeds** (YouTube Shorts, Instagram Reels, Facebook Reels) without blocking the rest of the site.
- **Pause every website**, if you want. Login pages, search engines and localhost are skipped by default.
- **Limit your visit** to 5, 15 or 30 minutes. The pause screen comes back when time is up.
- **Focus timers** of any length up to 8 hours. You can lock a timer so it can't be stopped early.
- **Schedules** that turn blocking on at set times.
- **Snooze** everything for 5 minutes.

## Screenshots

**Toolbar popup**

<img src="docs/popup.png" width="320" alt="Toolbar popup with Allow, Pause and Block buttons for the current site, a focus timer and pause options">

**Blocked site**

![Blocked page for reddit.com](docs/blocked.png)

**Choosing sites**

![Settings page with a table of categories, short video feeds and your own sites](docs/settings.png)

**Schedules and other blocking settings**

![Settings page with schedules, blocked page message and theme](docs/schedule.png)

**Stats**

![Settings page with visits stopped in the last 7 days](docs/stats.png)

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| Alt+Shift+F | Turn blocking on or off |
| Alt+Shift+P | Turn pause on every website on or off |
| Esc | Close the tab from a pause or blocked page |

You can change the first two at `chrome://extensions/shortcuts`.

## Privacy

There is no account, no tracking and no server. Settings and stats stay in your browser, and stats are deleted after 30 days. The extension needs access to all websites so it can show the pause screen on any site you choose.

## Development

There is no build step and nothing to install. Edit the files, then click reload on `chrome://extensions`. The scripts need Node.js.

```bash
npm test         # unit tests
npm run verify   # manifest, icon and file checks
npm run icons    # regenerate the icons
```
