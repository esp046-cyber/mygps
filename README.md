# My GPS Offline 2026 — Universal Offline Satellite GPS PWA

Live URL: **https://esp046-cyber.github.io/mygps/**

A complete, zero-dependency, 100% offline Progressive Web App designed for **iPhone 8 Plus (iOS Safari)**, Android, and Desktop. It reads your device's internal hardware GNSS/GPS receiver directly from satellites with **zero internet connection**.

## How to Upload to GitHub Pages (`esp046-cyber/mygps`)

1. Unzip `mygps-offline-pwa-2026.zip` on your computer or phone.
2. Open your empty GitHub repository: `https://github.com/esp046-cyber/mygps`.
3. Upload **all extracted files and folders** (`index.html`, `manifest.webmanifest`, `sw.js`, `offline.html`, `css/`, `js/`, `icons/`, `images/`, `screenshots/`, `.well-known/`, favicons, `robots.txt`) directly to the root of the `main` branch (make sure `index.html` is at the top level, not nested inside an extra subfolder).
4. In GitHub, go to **Settings → Pages**:
   - Source: **Deploy from a branch**
   - Branch: `main` / `/ (root)` → click **Save**.
5. Wait 1–2 minutes, then visit `https://esp046-cyber.github.io/mygps/`.

## How to Install & Use Offline on iPhone 8 Plus

1. Open `https://esp046-cyber.github.io/mygps/` in **Safari** once while connected to Wi-Fi/data so the Service Worker caches all 25 app files locally.
2. Tap the Safari **Share** icon → **Add to Home Screen** → **Add**.
3. Go to **Settings → Privacy & Security → Location Services**:
   - Turn **Location Services ON**
   - Tap **Safari Websites** → select **While Using the App** and enable **Precise Location**.
4. You can now launch **My GPS** from your Home Screen with **no internet / Airplane Mode ON** and read live satellite coordinates, tactical radar, compass, waypoints, and GPX tracks.
