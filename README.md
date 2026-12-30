# Still

A Chrome extension that blocks distracting websites, or makes you wait a few seconds before they open.

![Waiting screen](docs/pause.png)

## Install

1. [Download the ZIP](https://github.com/iamArham10/focus-extension/archive/refs/heads/main.zip) and unzip it, or clone this repository.
2. Open `chrome://extensions`. This also works in Chromium, Brave and Edge, version 120 or newer.
3. Turn on **Developer mode** in the top right.
4. Click **Load unpacked** and pick the unzipped folder, the one with `manifest.json` in it.
5. Answer the three questions on the page that opens.

Keep the folder where it is. Chrome loads the extension from there.

## How to use it

Click the Still icon in the toolbar and press the big button. **Yellow means on, dark means off.** That's all you need day to day.

<img src="docs/popup.png" width="694" alt="The toolbar popup twice: yellow with a Turn off button while Still is on, and dark with a Turn on button while it is off">

The first time, Still asks three questions: which sites distract you, what should happen when you open one, and when it should be on.

![Setup, step 1 of 3: Which sites distract you?](docs/setup.png)

Each site or group of sites is set to one of three things:

- **Open**: Still leaves it alone.
- **Wait**: you wait a few seconds, then decide if you still want to open it.
- **Block**: it doesn't open.

## What else it can do

- **Focus timer**: blocks your sites for up to 8 hours, with breaks if you want them. It asks how long, whether you want breaks, and whether you can stop early. You get a notification when a break starts, when it ends, and when time is up.
- **Schedule**: turns Still on and off at set times. Turning it off by hand lasts until that time would have ended.
- **Turn off for 5 minutes**: it turns itself back on.
- **Short videos**: blocks YouTube Shorts, Instagram Reels and Facebook Reels without blocking the rest of the site.
- **"Log in with Facebook", X and Reddit** keep working on other sites while those networks are blocked, except during a timer where nothing opens, and with Never open. You need to be logged in to the network already.
- **Work log**: every focus timer of a minute or longer is saved with the type of work, an optional note and how long you focused. Add past work by hand, set a daily goal, and download it all as a CSV file.
- **Stats**: visits stopped in the last 7 days.

Under **More options** in Settings, for those who want them:

- **Make it harder to turn off**: hold a button for 5 seconds, or choose Never open, where blocked sites stay shut until you change that setting.
- **Waiting**: how long, what the screen shows, and whether to wait before every website. Login and payment pages, search engines and localhost are skipped by default.
- **Blocked page** message, light or dark theme, backup and reset.

## Screenshots

**Focus timer**

<img src="docs/session.png" width="340" alt="Toolbar popup with a running focus timer and a Stop the timer button">

**Blocked site**

![Blocked page for reddit.com](docs/blocked.png)

**Choosing sites**

![Settings page with groups of sites, each set to Open, Wait or Block](docs/settings.png)

**Schedule**

![Settings page with the times Still turns on by itself](docs/schedule.png)

**Work log**

![Work log with a daily goal, time per type of work and a list of sessions](docs/log.png)

**Stats**

![Settings page with visits stopped in the last 7 days](docs/stats.png)

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| Alt+Shift+F | Turn Still on or off |
| Alt+Shift+P | Turn waiting before every website on or off |
| Esc | Close the tab from a waiting or blocked page |

You can change the first two at `chrome://extensions/shortcuts`.

## Limits

Still covers normal browsing in this browser, even with the strictest settings. It can't stop you from removing the extension, using another browser, or using an incognito window. If you allow Still in incognito, blocked sites may show a Chrome error there instead of Still's blocked page.

## Privacy

There is no account, no tracking and no server. Settings, stats and the work log stay in your browser. Site stats are deleted after 30 days, and the work log stays until you delete it. The extension needs access to all websites so it can work on any site you choose.

## Development

There is no build step and nothing to install. Edit the files, then click reload on `chrome://extensions`. The scripts need Node.js.

```bash
npm test         # unit tests
npm run verify   # manifest, icons, and that every file and element used exists
npm run icons    # regenerate the icons
```
