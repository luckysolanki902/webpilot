# Webpilot documentation

[Documentation](https://webpilot.luckysolanki.com/) · [API reference](https://webpilot.luckysolanki.com/api/) · [Practice form](https://webpilot.luckysolanki.com/practice/)

The static site builds from guides in `docs/`, the Python client README, the deployment guide, and Markdown files in `website/content/`. Its operation catalog uses the same Zod field definitions as the browser engine. The public site has no server-side application, login, external fonts or analytics. The practice form only changes the local DOM.

## Build from a clean checkout

Use the repository root and Node.js 22.13+ or 24.

```sh
npm ci --ignore-scripts
npm ci --prefix website --ignore-scripts
npm run build
npm --prefix website run build
npm --prefix website test
npx --no-install playwright install chromium --only-shell
npm --prefix website run e2e
python3 -m http.server 8080 --bind 127.0.0.1 --directory website/public
```

Browse http://127.0.0.1:8080. To run the interaction suite against the published site, set `DOCS_ORIGIN=https://webpilot.luckysolanki.com` before the e2e command.

The charts use the checked-in `bench/sdk54-*.json` files. Keep the agent workflow, warm SDK calls and fresh processes separate. The first-fill charts distinguish immediate readback from the default 100 ms stability check. Each mode also includes a chart that starts at browser launch. Show one Webpilot release alongside external clients. Keep internal baselines in the raw evidence.

Run `node bench/verify54.mjs` from the repository root after refreshing the data. Rebuild the website and rerun the tests to check the printed tables, chart values, sample counts and mobile layout.

## Edit a guide

Add the source path, URL, icon and navigation label in `pages.mjs`. Keep the single H1 at the top and name H2 sections for what a reader wants to do. Search, navigation, the sitemap, the page outline, Markdown exports and `llms.txt` come from this source list. The quickstart synchronizes its interface tabs across examples. Keep those sections in the same order.

Add a new SDK operation to a group in `catalog.mjs` and describe its effect and constraints. Include examples for state changes and how to verify the outcome. The checks reject missing operations and broken local links.

## Deployment

GitHub Actions builds and checks every PR without deployment credentials. Production publishing is manual. Inspect the generated files in `website/public/` and deploy only the contents of this directory to the Vercel project `webpilot-docs`. The directory contains its own Vercel configuration and asset licenses. Keep Vercel project metadata and credentials out of version control.

```sh
vercel deploy website/public --project webpilot-docs --prod --yes
```

After deploying, check the custom hostname, the examples, the operation search and one Markdown page. Check that the production alias points to the new deployment.
