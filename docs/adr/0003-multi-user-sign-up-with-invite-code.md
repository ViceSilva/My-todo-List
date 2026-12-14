# Multi-user sign-up, gated by an invite code

The app began as single-account with no public sign-up: `createUser` refused a second user. We reversed that so people can create accounts from the desktop sign-in screen. Data was already scoped by `user_id` on every query, so accounts are isolated without schema changes.

Registration is gated by a server-side `SIGNUP_CODE`, because the server is self-hosted and reachable from the internet. With no code set, `/auth/register` is not registered at all, so existing deployments behave as before. The code is compared in constant time and attempts are rate-limited per IP (5 per 15 minutes).

Email is not verified (there is no mail infrastructure) and there is no password reset; the email is only a login name. A taken email answers 409, which reveals that the email exists, but only to someone who holds the code. Passwords are 12-1024 characters, enforced by the server, CLI and desktop form from one shared constant. A successful registration returns a session token, as login does.
