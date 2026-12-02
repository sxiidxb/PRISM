const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

export const log = (...args) => console.log(`[${stamp()}]`, ...args);
export const warn = (...args) => console.warn(`[${stamp()}] WARN`, ...args);
export const error = (...args) => console.error(`[${stamp()}] ERROR`, ...args);
