# Butler's Pizza Website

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

Email recovery works only when `ADMIN_EMAIL`, `PUBLIC_SITE_URL`, and SMTP settings are configured on the server. Keep `DATA_DIR` persistent so the password and reset data survive restarts. If recovery is not configured, ask the server operator to configure it.

## Send website forms to the admin email

The admin login email is saved in the browser; it does not automatically control form delivery. The catering and job-application forms currently send through FormSubmit to `3dbutlerpizza@att.net`. There is no FormSubmit dashboard setting to connect the admin account; the recipient is set in each form's HTML.

To send forms to the admin inbox:

1. In `butlers-pizza/catering.html` and `butlers-pizza/faq.html`, change each form's `action` to `https://formsubmit.co/your-admin-email@example.com`. Replace the example address with the admin inbox.
2. Deploy the changed files to the website.
3. Submit each form once. If FormSubmit sends an activation email to that inbox, open it and click its activation link.
4. Submit both forms again to confirm the messages arrive.

Set the server's `ADMIN_EMAIL` to the same inbox if it should also receive password-reset links.


## Put the site on GoDaddy

The current **Websites + Marketing Basic** plan cannot run this custom Node.js/Express site. Use a GoDaddy hosting plan that explicitly supports Node.js applications, or a Node.js host. Uploading only the `butlers-pizza` folder to Websites + Marketing will not run the app; `server.js` must run as a web application.

1. In GoDaddy, create a Node.js application, connect or upload this repository, install dependencies, and set its start command to `npm start`. The app uses the host-provided `PORT`.
2. Configure these values in the host's private environment settings:
   - `NODE_ENV=production`
   - `ADMIN_PASSWORD` — a strong password with at least 12 characters
   - `ADMIN_EMAIL` — the recovery inbox; use this same email for the browser's admin account
   - `PUBLIC_SITE_URL` — the current app URL (use GoDaddy's preview URL for testing, then `https://butlerpizza.com` after connecting the domain)
   - `DATA_DIR` — private, persistent storage outside the public website folder
   - `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` — required for emailed password resets; `SMTP_FROM` is optional
   - `ORDER_EMAIL` and `TAX_RATE` for website orders
   - `STRIPE_SECRET_KEY` only if enabling online card payments
3. Confirm that the hosting plan keeps `DATA_DIR` persistent and private, and run only one app instance. The site stores published edits, admin password data, order settings, and order records there.
4. Test the temporary GoDaddy URL: log in, publish a small test edit, open the public page, check the ordering option, submit both forms, and test password recovery.
5. After testing, connect `butlerpizza.com` to the Node.js app in GoDaddy and follow its DNS instructions. Keep the existing site until the new one works.

If the GoDaddy plan does not provide a persistent private folder for `DATA_DIR`, do not publish from that setup; site edits and admin data may be lost after a restart or deployment. The live GoDaddy site is not changed by editing this repository.

## Stylesheets

Edit `butlers-pizza/styles.scss` for shared site styles or the matching page `.scss` file for page-specific styles. Run `npm run build:css` to compile the Sass files to CSS.
