# Butler's Pizza Website


## Run Site
npm ci installs the project’s dependencies; you only need it the first time, or after dependencies change. npm start runs the full Express app. Then open http://localhost:8080 in your browser. Keep the terminal open while using the site; press Ctrl+C there to stop it.


## Open the admin page

1. Open the public website.
2. Hold **Ctrl** + **A** + **D** within 2.5 seconds without releasing Ctrl.
3. Log in on the Admin Portal. Bookmark the public website if you wish, but do not bookmark the admin page; use the shortcut to open it. If you bookmark the site when attempting to log onto the admin portal, retry access attempt.

On the first visit in a browser, create its local admin account. Use the same email as the server's `ADMIN_EMAIL` recovery setting and the server's admin password. The account email is stored only in that browser.

## Edit and publish

1. Choose a page in the editor and click the text or image you want to change.
2. Changes stay in your preview. Choose **Save & Publish**, then confirm to publish them for everyone.
3. Cancel to keep editing. Choose **Continue editing**, **Log out**, or **Return to Butler's Pizza** after publishing.
4. If you leave with unpublished edits, confirm whether to discard them.

Lunch items edited on Home, Menu, or Lunch Specials are shared across those pages and website ordering after publishing. Menu item prices and coupon choices in website ordering also use published edits. Customers may need to refresh an open ordering page; items already in a cart must be re-added if their price changes. Heartland is a separate ordering system and must be updated there separately.

## Switch the ordering button

In the admin editor, open the ordering settings, select **Heartland** or **Website ordering**, enter the admin password, and confirm. Heartland is the current default. Website ordering requires its payment and order settings to be configured before customers use it.

## Edit and download menu pictures

1. Choose **Menu Pictures** in the editor's page list.
2. Edit a menu poster in the preview. Poster download buttons are enabled after a poster edit is staged.
3. Download the individual poster or all posters as PNG files for store use.
4. Downloading is separate from publishing. Choose **Save & Publish** to show the edits on the public site, or discard them if you do not want them published.

## Reset the admin password

1. Select **Forgot admin password?** on the Admin Portal access screen and enter the server's `ADMIN_EMAIL`.
2. Open the email link and set a new password with at least 12 characters. The link expires after 15 minutes.
3. Log in with the new password.

Email recovery works only when `ADMIN_EMAIL`, `PUBLIC_SITE_URL`, and SMTP settings are configured on the server. Keep the configured data store persistent: file mode uses `DATA_DIR`, while MySQL mode stores the password hash and reset data in the database. If recovery is not configured, ask the server operator to configure it.

## Send website forms to the admin email

The admin login email is saved in the browser; it does not automatically control form delivery. The catering and job-application forms currently send through FormSubmit to `3dbutlerpizza@att.net`. There is no FormSubmit dashboard setting to connect the admin account; the recipient is set in each form's HTML.

To send forms to the admin inbox:

1. In `butlers-pizza/catering.html` and `butlers-pizza/faq.html`, change each form's `action` to `https://formsubmit.co/your-admin-email@example.com`. Replace the example address with the admin inbox.
2. Deploy the changed files to the website.
3. Submit each form once. If FormSubmit sends an activation email to that inbox, open it and click its activation link.
4. Submit both forms again to confirm the messages arrive.

Set the server's `ADMIN_EMAIL` to the same inbox if it should also receive password-reset links.


## Put the site on GoDaddy

The custom site is an Express/Node.js app (`server.js`), not a GoDaddy Websites + Marketing template. GoDaddy lists Express as supported by Node.js Hosting. Its **Web Hosting Economy** plan includes Node.js Hosting and one published app, so it is the entry-level GoDaddy option for running this one-site project. See [GoDaddy Web Hosting plans](https://www.godaddy.com/hosting/web-hosting) and [GoDaddy's Node.js Hosting guide](https://www.godaddy.com/help/what-is-nodejs-hosting-42915).

### Price and what to buy

The current Websites + Marketing subscription has been reported as **$16.99/month**. A possible **$14.99/month** Economy monthly price would be $2/month ($24/year) less, but do not assume that is the recurring price: GoDaddy's public Web Hosting page currently also advertises an introductory price for a three-year term, and prices/renewals depend on the billing term and account. Before checkout, select **Economy** and monthly billing, then check the order summary for the amount due today and the renewal price. Only count the $2/month saving if the Economy renewal price really is $14.99/month and the current subscription really renews at $16.99/month. Add-ons, taxes, and any remaining term can change the total.

Buy **Web Hosting Economy**, not Websites + Marketing Premium or Commerce. They are separate subscriptions. Do not cancel the old website plan until the new site has been tested and connected successfully.

### Keep the current domain

You do **not** need to transfer the domain registration or buy a new domain. Keep `butlerpizza.com` in the same GoDaddy account, and connect that existing domain to the new Node.js app after testing. GoDaddy says it can configure DNS automatically when connecting a GoDaddy domain; pointing the domain to the new app does change its DNS destination. The old Websites + Marketing site will stop appearing at that domain once the new app is connected. Keep the domain registration active when canceling Websites + Marketing. If GoDaddy cannot connect it automatically, use the exact DNS records it provides; do not guess or delete unrelated email records.

### Simple transfer steps

1. In GoDaddy, open [Web Hosting](https://www.godaddy.com/hosting/web-hosting), choose **Economy**, choose the monthly term if that is what you want, and verify the full checkout and renewal prices. Purchase it in the account that owns `butlerpizza.com`.
2. Open [GoDaddy Node.js Hosting](https://www.godaddy.com/nodejs), choose **Connect GitHub**, authorize the repository, and select this website's repository and branch. The project includes `package.json` and `server.js`; GoDaddy supports Express and installs the listed packages. Import it to preview. Do not upload `.env`, passwords, or other secrets in the source files.
3. Open the app's **Database** area and use the managed MySQL connection details GoDaddy provides. GoDaddy documents the database as included with a published app; if the details are not shown in preview, first publish to the temporary GoDaddy app URL, not your custom domain. Do not connect `butlerpizza.com` yet.
4. If you have existing custom-site data to keep, upload the JSON/JSONL files from your local ignored `data/` folder to the app's private app-root `data/` folder using GoDaddy's app File Manager. This is the default `DATA_DIR`; if you configure a different `DATA_DIR`, upload the files there instead. The app serves only the `butlers-pizza/` folder publicly, so keep `data/` outside that folder. Do not commit the data files to GitHub or put them in the website folder. If GoDaddy does not provide a private way to upload them, pause and arrange a secure import before continuing.
5. In GoDaddy, open **Node.js Hosting** > **My Apps** > your app > **Settings** > **Secrets**. Add these database variables with the matching values from the app's **Database** area. GoDaddy encrypts app secrets; never add them to GitHub, `.env.example`, or website files:
   - `PERSISTENCE_DRIVER=mysql`
   - `MYSQL_HOST` — the database host
   - `MYSQL_PORT` — the database port (usually `3306`; use GoDaddy's value)
   - `MYSQL_USER` — the database username
   - `MYSQL_PASSWORD` — the database password
   - `MYSQL_DATABASE` — the database name
   - `MYSQL_SSL=true` and `MYSQL_SSL_CA` only if GoDaddy supplies/requires TLS settings
   - If GoDaddy gives one MySQL connection URL instead of separate fields, add it as the encrypted `MYSQL_URL` secret instead of the host/user/password/database fields.
6. In the same **Secrets** screen, add the app's other required values:
   - `NODE_ENV=production`
   - `ADMIN_PASSWORD` — a strong password with at least 12 characters
   - `ADMIN_EMAIL` — recovery inbox; use the same email for the browser's admin account
   - `PUBLIC_SITE_URL` — use the temporary GoDaddy app URL while testing
   - `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`; `SMTP_FROM` is optional and SMTP is needed for emailed password resets
   - `ORDER_EMAIL` and `TAX_RATE` if website orders will be used
   - `STRIPE_SECRET_KEY` only if enabling online card payments
7. Restart/redeploy the app. In MySQL mode, the code creates its tables and imports saved site edits, POS setting, admin password hash, reset data, and orders from `data/` if those legacy files are present. It will not overwrite records already in MySQL. If MySQL settings are missing or the database cannot be reached, the app fails to start rather than silently falling back to files.
   - If you import `admin-auth.json`, its existing password hash remains authoritative. Log in using that existing admin password, or use the emailed reset flow after SMTP is configured.
8. Test the temporary GoDaddy URL: log in, publish and reload a test edit, switch POS settings if desired, test password recovery and both forms, then restart/redeploy and log in again to confirm saved data remains. Website ordering is optional; card payments additionally need Stripe configured.
9. After tests pass, update `PUBLIC_SITE_URL` to `https://butlerpizza.com` in **Settings** > **Secrets**, save, and restart/redeploy. In **Settings**, choose the domain option, select the existing `butlerpizza.com`, and confirm. GoDaddy says DNS can be configured automatically for a domain in the same account. Test the live domain and SSL.
10. Keep Websites + Marketing and the domain registration active while testing the new live site. After confirming the site, admin, forms, and data work, cancel only the old Websites + Marketing subscription if you no longer need it. Keep the domain registration and any email subscriptions active.

GoDaddy documents a managed database for published apps and encrypted app secrets. This code stores admin passwords as salted hashes and reset tokens as hashes; it never stores the MySQL password in the database or source code. Database records and GoDaddy Secrets are separate: the app connects using the credentials in Secrets. GoDaddy's backup and retention details depend on its current plan; confirm automated backup/restore coverage and configure a regular backup before relying on the database as the only copy. Keep backups encrypted and access-restricted. Do not put database credentials, admin data, or backups in `public/assets`.

### Update code after the site is live

1. Make the code change in VS Code (or ask Copilot to help) and test it locally.
2. Back up the database before deploying; see the backup instructions below.
3. Commit and push the tested change to the GitHub branch connected to GoDaddy. Keep passwords, `.env`, database exports, and other secrets out of GitHub; use GoDaddy **Secrets** for server credentials.
4. Open the app in GoDaddy, select **GitHub** > **Pull from remote**, and preview the changes. When ready, select **Publish**, then **Publish** again. See [GoDaddy's GitHub sync instructions](https://www.godaddy.com/help/sync-my-nodejs-app-with-github-using-godaddy-hosting-43132).
5. Check the live website and affected features after publishing.

For routine menu and specials changes, use the live site's admin portal and choose **Save & Publish** instead; a code deployment is not needed. Local code changes do not reach the live site until they are pushed and deployed.

### Back up and protect the MySQL data

The app does **not** create or schedule backups. GoDaddy's encrypted **Secrets** protect connection credentials; they do not encrypt a SQL export or prove that the managed Node.js database is included in cPanel backups. Confirm GoDaddy's backup coverage, restore steps, and retention period for this specific Node.js app database.

For a manual backup:

1. Sign in to GoDaddy and open **Node.js Hosting** > **My Apps** > your app > **Database**.
2. Use the database **Export** option to download an SQL backup. If the panel has no export option, ask GoDaddy Support how to export and restore this managed database before putting important data there.
3. Before each deployment that changes database behavior, and at least weekly while taking website orders, make a fresh export. Confirm the downloaded file is not empty and has the expected date.
4. Encrypt the export before storing it: on Windows, use a BitLocker-protected drive or create an AES-256 encrypted archive with 7-Zip. Use a unique strong archive password and keep it in a password manager, separate from the backup.
5. Store the encrypted copy somewhere private and separate from the website/GitHub. Keep at least the four most recent weekly copies; delete older copies only after confirming a newer backup can be opened and restored. Keep any longer-term order records only as long as the business needs them.
6. Do not leave an unencrypted `.sql` export in a shared folder, website directory, Git repository, or email attachment. Periodically ask GoDaddy to confirm that you can restore a backup, not only download one.

These are manual steps; this project does not currently have an automatic backup schedule or an independent backup destination.

## Stylesheets

Edit `butlers-pizza/styles.scss` for shared site styles or the matching page `.scss` file for page-specific styles. Run `npm run build:css` to compile the Sass files to CSS.
