export function isPaStorageFull(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /PA_STORAGE_FULL|no space left on device|not enough space on the disk|disk is full|os error (?:28|39|112)\b/i.test(text);
}

export function paStorageFullMessage(detail: string): string {
  return `PA acquisition cannot continue because the computer's storage is full. The PA data may be incomplete. Free disk space or choose another Data Root in Settings before trying again.\n\n${detail}`;
}

export async function stopPaAfterStorageFailure(
  stop: () => Promise<unknown>,
  park: () => Promise<unknown>,
): Promise<string[]> {
  const errors: string[] = [];
  for (const action of [stop, park]) {
    try {
      await action();
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  return errors;
}
