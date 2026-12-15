// Local test shim: the real @tauri-apps/api is used in the actual app build.
export async function invoke<T>(_cmd: string, _args?: unknown, _opts?: unknown): Promise<T> {
  throw new Error('tauri not available in browser test');
}
