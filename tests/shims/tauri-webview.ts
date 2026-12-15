export function getCurrentWebview() {
  return { onDragDropEvent: async (_cb: (e: { payload: { type: string; paths: string[] } }) => void) => () => {} };
}
