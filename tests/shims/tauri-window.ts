export function getCurrentWindow() {
  return { onCloseRequested: async (_cb: unknown) => () => {}, destroy: async () => {} };
}
