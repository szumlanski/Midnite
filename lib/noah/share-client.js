// Client-safe bits of the share logic (no server imports).
export const isShareId = (id) => typeof id === "string" && id.startsWith("share:");
