AIC & UCMO Management System - GitHub/Cloudflare package

1) Apps Script: replace the existing Code.gs with this Code.gs, save, run setupSystem() once if sheets are not already created, then Deploy > Manage deployments > Edit > New version. Execute as Me; access: Anyone. Copy the /exec URL.
2) GitHub: upload all files in this folder to the repository root.
3) config.js: replace PASTE_APPS_SCRIPT_WEB_APP_EXEC_URL_HERE with the deployed Apps Script /exec URL.
4) Cloudflare Pages: connect the GitHub repository; framework preset None; build command blank; output directory / (root).
5) Open the Cloudflare URL, login using the existing sheet Users tab credentials.

Local data: IndexedDB stores downloaded spreadsheet snapshots and cached server responses. Download refreshes local data from Sheets. Upload merges local snapshot records into Sheets and replays queued report-analysis edits. No API secret is added; existing username/PIN login and role/team permissions remain.

IMPORTANT: This package preserves the provided app's existing screens and business logic. The existing app does not expose target-editing controls in the supplied HTML; target saveTarget remains available in the backend API. Test with a copy of the spreadsheet before production.
