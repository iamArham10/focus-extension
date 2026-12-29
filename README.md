# Still

A Chrome extension that blocks distracting websites, or makes you wait a few seconds before they open.

![Pause screen](docs/pause.png)

## Install

1. [Download the ZIP](https://github.com/iamArham10/focus-extension/archive/refs/heads/main.zip) and unzip it, or clone this repository.
2. Open `chrome://extensions`. This also works in Chromium, Brave and Edge, version 120 or newer.
3. Turn on **Developer mode** in the top right.
4. Click **Load unpacked** and pick the unzipped folder, the one with `manifest.json` in it.
5. Choose which sites to block or pause on the setup page that opens.

Keep the folder where it is. Chrome loads the extension from there.

## What it does

- **Block** a site so it doesn't open, or **pause** it so you wait first. Set this from the toolbar for the site you're on, or for whole categories such as social media, video and news.
- **Block short video feeds** (YouTube Shorts, Instagram Reels, Facebook Reels) without blocking the rest of the site.
- **"Log in with Facebook", X and Reddit** keep working on other sites while those networks are blocked, except in Strict and Never open. You need to be logged in to the network already.
- **Pause every website**, if you want. Login and payment pages, search engines and localhost are skipped by default.
- **Limit your visit** to 5, 15 or 30 minutes. The pause screen comes back when time is up.
- **Study sessions** of any length up to 8 hours. Split one into focus parts with breaks between, like 4 × 30 minutes with 5 minute breaks. You get a notification when a break starts, when it ends, and when the session is over.
- **Three session modes**:
  - *Normal*: blocked sites open on breaks, and you can stop any time.
  - *Locked*: blocked sites open on breaks, but you can't stop early.
  - *Strict*: blocked and paused sites don't open at all until the session ends, not even on breaks. If you also pause every website, the ones you haven't listed still just make you wait.
- **Never open**: a setting that keeps blocked sites shut outside sessions too, and turns blocking on: no "open for 5 minutes" button, no snooze. Find it in Settings, under Blocking.
- **Work log**: every session of a minute or longer is saved with the type of work, an optional note and how long you focused. Add past work by hand, edit entries, and download it all as a CSV file.
- **Daily goal** and how many days in a row you met it.
- **Saved as you go**: your popup choices, half-written notes, a running session and the log survive closing the popup or the browser. Export puts settings, stats and the log in one file.
- **Schedules** that turn blocking on at set times.
- **Snooze** everything for 5 minutes.

## Screenshots

**Toolbar popup**

<img src="docs/popup.png" width="320" alt="Toolbar popup for setting up a study session, with buttons for the current site and pause options">

**Study session running**

<img src="docs/session.png" width="320" alt="Toolbar popup during a strict session, with time left and progress through its four parts">

**Blocked site**

![Blocked page for reddit.com](docs/blocked.png)

**Choosing sites**

![Settings page with a table of categories, short video feeds and your own sites](docs/settings.png)

**Schedules and other blocking settings**

![Settings page with schedules, blocked page message and theme](docs/schedule.png)

**Work log**

![Work log with a daily goal, time per type of work and a list of sessions](docs/log.png)

**Stats**

![Settings page with visits stopped in the last 7 days](docs/stats.png)

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| Alt+Shift+F | Turn blocking on or off |
| Alt+Shift+P | Turn pause on every website on or off |
| Esc | Close the tab from a pause or blocked page |

You can change the first two at `chrome://extensions/shortcuts`.

## Limits

Strict mode covers normal browsing in this browser. It can't stop you from removing the extension, using another browser, or using an incognito window. If you allow Still in incognito, blocked sites may show a Chrome error there instead of Still's blocked page.

## Privacy

There is no account, no tracking and no server. Settings, stats and the work log stay in your browser. Site stats are deleted after 30 days, and the work log stays until you delete it. The extension needs access to all websites so it can block or pause any site you choose.

## Development

There is no build step and nothing to install. Edit the files, then click reload on `chrome://extensions`. The scripts need Node.js.

```bash
npm test         # unit tests
npm run verify   # manifest, icons, and that every file and element used exists
npm run icons    # regenerate the icons
```
