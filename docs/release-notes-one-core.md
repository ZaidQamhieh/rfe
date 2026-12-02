# One core release notes

## Account options after an upgrade (FR-13)

An upgraded install keeps both account options off until the owner turns one on in desktop Settings:
"Add a central server" or "Host a central server". While both are off, the computer refuses login, register
and adduser over HTTPS, and the sign-in pages in the web companion and on the phone are hidden. Devices that
are already signed in keep working. Switching an option off revokes nobody.

GET /health now reports accountsOn to every caller, so the phone can tell whether to show the sign-in pages.
