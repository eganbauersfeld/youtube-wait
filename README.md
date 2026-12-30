# YouTube Wait

A browser extension that makes you wait and say what you're watching before YouTube opens. It also tracks your time, with daily and weekly stats.

![The wait screen, with a countdown and a box asking what you're here to watch](docs/wait-screen.png)

It works in Chromium browsers such as Brave, Chrome and Edge.

## Install
1. Download [youtube-wait.zip](https://github.com/eganbauersfeld/youtube-wait/releases/latest/download/youtube-wait.zip) and unzip it somewhere you won't delete it, like Documents. The browser loads the extension from that folder.
2. Open your browser's extensions page: `brave://extensions`, `chrome://extensions` or `edge://extensions`.
3. Turn on **Developer mode**.
4. Click **Load unpacked** and pick the `youtube-wait` folder.
5. To cover private windows too, open the extension's **Details** and allow it in private or incognito windows.

## How it works
- **Homepage, and videos you click inside YouTube:** a 30 second wait, plus 10 seconds each time you open one that day, up to 1 minute.
- **Video links from outside YouTube:** 10 seconds, plus 5 each time, up to 20 seconds.
- **After 1 hour 30 minutes in a day:** waits go up to 5 minutes, or 1 minute for links.
- Each wait ends with you typing what you're there to watch. The countdown only runs while the tab is visible.
- Every 20 minutes of watching, the wait screen comes back as a check-in.
- Your stats show on the first wait screen each day, and again when you reach 1 hour 30 minutes.
- Search and channel pages open normally. Hover previews are turned off.
- Stats reset at 4am, and last week's recap shows on the first wait screen of each new week.

You can change the times or pause it from the toolbar icon. Getting into settings means typing out a long phrase, with no pasting.

## Privacy
By default everything stays in your browser and the extension makes no network requests. It saves your watch time, what you typed and the address of the page you opened, and deletes them after 70 days.

If you turn on **Show phone and computer together** in the popup, it sends your seconds per day, with a random device ID, to the address in the sync code you paste. It never sends what you typed or opened. This pairs with [Feed](https://github.com/eganbauersfeld/video-feed), which has the server code.

## Files
- `background.js`: wait times, stats and storage
- `content.js`: the wait screen and time tracking
- `popup.html`, `popup.js`, `popup.css`: stats and settings
