# Maths AI — Chrome extension (Manifest V3)

A small personal-use Chrome extension that captures the visible current tab, sends the screenshot to Gemini, and displays the final answer in a floating top-left panel. Retry takes a fresh screenshot and solves it again automatically.

## Install locally

1. Download and unzip `maths-ai-extension.zip`.
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode**.
4. Choose **Load unpacked** and select the unzipped `math-mate-extension` folder.
5. Open the extension's **API settings** page and paste a newly generated Gemini API key.
6. Pin Maths AI, open a normal webpage containing a maths question, and click **Solve question**.

## Use

- **Solve question** captures the visible part of the active tab.
- The answer appears in a floating panel at the top-left of the webpage.
- The panel stays visible when the extension popup closes.
- **Retry** hides the panel during capture, takes a fresh screenshot, and automatically asks Gemini again.
- The × button dismisses the panel.

## Notes and limitations

- Only the currently visible viewport is captured; scroll to the question first.
- Chrome internal pages (`chrome://`), the Chrome Web Store, and some protected pages cannot be scripted or captured.
- This is a personal-use starter. An API key stored in extension storage is not a secure secret: someone with access to the browser/profile can extract it. For distribution to other users, put Gemini calls behind your own authenticated backend and never ship a shared API key in the extension.
- API usage may incur charges or be subject to quotas. Restrict the key to the Gemini API and monitor usage in Google AI Studio / Google Cloud.
- The default model is `gemini-2.5-flash`; change it in API settings if your project uses another supported model.

## Files

- `manifest.json` — Manifest V3 configuration
- `popup.html`, `popup.js`, `styles.css` — extension popup
- `options.html`, `options.js` — local API configuration
- `service-worker.js` — screenshot capture, Gemini request, and overlay injection
