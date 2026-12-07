The beginning collaboration between partners, this is used to officialize the repo and add collaborants.

## Stylesheets

Edit `butlers-pizza/styles.scss` for shared site styles and the matching page `.scss` file for page-specific styles. The HTML pages load the compiled shared stylesheet and their own compiled page stylesheet.

After installing dependencies with `npm install`, run `npm run build:css` to compile the Sass files to CSS.

## Form submissions

The catering inquiry and job application forms use FormSubmit to deliver submissions to the Butler's Pizza mailbox. Before form submissions can be delivered, the mailbox owner must complete FormSubmit's one-time activation from the confirmation email. The address submitted in each form is used as the reply-to address; the message itself is sent through FormSubmit. Job applications include the applicant's date of birth.

## Online ordering

Heartland is the default ordering provider. The ordering switch uses the same server-verified password as the admin login. For local development, the first local admin login or account setup initializes the server password. On Render, set `ADMIN_PASSWORD` to the existing admin password (at least 12 characters) before using the admin portal. Use HTTPS in production. For compatibility, the former `ORDER_SETTINGS_PASSWORD` is used only if `ADMIN_PASSWORD` is unset.

The provider setting and any password changed in the admin portal are stored in `DATA_DIR`. On Render, attach a persistent disk and set `DATA_DIR` to its mount path; without a disk both may reset on deployment or restart. Use a single server instance so every request sees the same setting. Order records also use `DATA_DIR`. If the password is lost, the server operator must reset it; the former browser-only reset link is not secure for a site-wide setting.