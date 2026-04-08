# RippleUGC Warmup Bot — Chrome Extension

Automatically warm up your Instagram and TikTok accounts before and after posting. The extension scrolls, watches, likes, and engages to boost your reach.

## Setup

1. Open Chrome and navigate to `chrome://extensions`
2. Enable **Developer Mode** (toggle in the top-right corner)
3. Click **Load unpacked** and select this `extension/` directory
4. Click the RippleUGC extension icon in your toolbar
5. Enter your API key from [rippleugc.com/settings](https://rippleugc.com/settings)

## How It Works

- The extension polls the RippleUGC API every 5 minutes for upcoming scheduled posts
- 5 minutes **before** a post is scheduled, it starts a warmup session (scrolling/watching content)
- 5 minutes **after** a post publishes, it runs another engagement session
- You can also trigger manual warmup sessions from the popup

## Development

For local development, change the API Base URL in the extension settings to `http://localhost:3000`.

## Icons

Place your icon files in the `icons/` directory:
- `icon16.png` (16x16)
- `icon48.png` (48x48)
- `icon128.png` (128x128)
