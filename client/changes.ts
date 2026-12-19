// Invalidate only the current client's sidebar snapshots after a manual read.
export const changes = new Set<(host: string) => void>();
