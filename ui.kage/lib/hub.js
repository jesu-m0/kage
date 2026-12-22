// AUTH_MODE=hub signs in at a separate service on a sibling domain. This build doesn't have that
// mode; the addresses stay configurable for whoever adds one.
export const HUB_URL = process.env.NEXT_PUBLIC_HUB_URL || '';
export const HUB_API = process.env.NEXT_PUBLIC_HUB_API || '';
