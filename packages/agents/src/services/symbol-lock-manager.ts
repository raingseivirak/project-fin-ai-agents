// ─────────────────────────────────────────────────────────────────────────────
// SymbolLockManager — prevents two goals buying the same symbol simultaneously
// ─────────────────────────────────────────────────────────────────────────────

export class SymbolLockManager {
  private static instance: SymbolLockManager | null = null;

  /** symbol → goalId that holds the lock */
  private locks: Map<string, string> = new Map();

  private constructor() {}

  static getInstance(): SymbolLockManager {
    if (!SymbolLockManager.instance) SymbolLockManager.instance = new SymbolLockManager();
    return SymbolLockManager.instance;
  }

  /** Try to acquire a lock for a symbol. Returns false if already locked by another goal. */
  tryLock(symbol: string, goalId: string): boolean {
    const existing = this.locks.get(symbol.toUpperCase());
    if (existing && existing !== goalId) return false;
    this.locks.set(symbol.toUpperCase(), goalId);
    return true;
  }

  release(symbol: string, goalId: string): void {
    const existing = this.locks.get(symbol.toUpperCase());
    if (existing === goalId) this.locks.delete(symbol.toUpperCase());
  }

  isLocked(symbol: string): boolean {
    return this.locks.has(symbol.toUpperCase());
  }

  lockHolder(symbol: string): string | undefined {
    return this.locks.get(symbol.toUpperCase());
  }
}
