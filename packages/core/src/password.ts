/** Length rules for account passwords; the server, CLI and desktop form all use these. */
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 1024;

/** An MCP token's expiry date can be at most this many days from today; the server enforces it, the UI limits the picker. */
export const MCP_TOKEN_MAX_DAYS = 365;
