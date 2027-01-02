export const byId = (id) => document.getElementById(id);
export const fileNameOf = (path) => path.split(/[\\/]/).at(-1) || path;
export const errorText = (error) => error?.message || String(error);
