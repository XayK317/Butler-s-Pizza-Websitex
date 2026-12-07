# Local admin demo

The page editor stores account details, sessions, and page content in browser storage. Page edits do not publish to other browsers or devices, and the local editor session is not secure access control. The server verifies the shared admin password before changing online ordering; see the main README for deployment requirements.

## Try it

1. Serve the `butlers-pizza` folder from a local web server. The editor uses same-origin page previews and does not work reliably from `file://`.
2. Open any site page and press `Ctrl+A`, then `D` while still holding `Ctrl`. The same shortcut opens `admin.html` directly.
3. On first use, create a local admin account. The password itself is not stored; the demo stores a salted password hash in this browser.
4. Sign in, choose a page, then click text in the preview to edit it in place. Click an image to select it; drop an image onto the image or the left-panel drop area, or choose a file. Local image files must be PNG, JPEG, WebP, or GIF and under 1 MB.
5. Click a link in the footer or page to edit its label or destination. Click a menu item to edit its title, description, or price.
6. Edits are saved to this browser's local storage and appear on the public pages when opened in the same browser and origin.
7. To recreate the admin login, open **Admin account** in the editor sidebar and choose **Recreate admin login**. First request confirmation to the current email, then open the confirmation link shown in the panel. This unlocks the new email, password, and confirmation fields for 10 minutes.

The account-change confirmation link is displayed in the browser; this demo cannot send email. Changing the password also requires the current server admin password. Forgotten passwords require server-operator access. The shortcut is only a convenience, not access control. A production editor needs server-side sessions, content storage, and a configured email provider.
