# ZXC Privat Bot

Test Telegram bot: catalog, item descriptions, demo purchases, order history, seller requests and admin commands.

Run: `npm start`. Build check: `npm run build`. Requires Node.js 22.13+. No external npm packages.

Runtime secrets: BOT_TOKEN, WEBHOOK_SECRET, OPS_SECRET, CLAIM_CODE. Configure these only in the host environment. Do not commit credentials.

This portable test host forces demo mode and cannot charge real money. Free hosts may lose their ephemeral SQLite data when restarted or redeployed. The management route is `/manage`; Telegram webhook is `/telegram`, guarded by its shared secret. Health check: `/health`.
