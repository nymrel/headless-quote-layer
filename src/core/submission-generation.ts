/**
 * Per-instance client-side dispatch guard. It is not a provider idempotency
 * mechanism: reset clears local state, not an already-issued external request.
 */
export interface SubmissionAttempt {
  generation: number;
}

export class SubmissionGenerationGuard {
  private generation = 0;
  private active: SubmissionAttempt | null = null;
  private completed = false;

  get currentGeneration(): number { return this.generation; }
  get busy(): boolean { return this.active !== null; }

  begin(expectedGeneration = this.generation): SubmissionAttempt | null {
    if (expectedGeneration !== this.generation || this.active || this.completed) return null;
    this.active = { generation: this.generation };
    return this.active;
  }

  isCurrent(attempt: SubmissionAttempt): boolean {
    return this.active === attempt && attempt.generation === this.generation;
  }

  finish(attempt: SubmissionAttempt, captured: boolean): void {
    if (this.active !== attempt) return;
    if (this.isCurrent(attempt) && captured) this.completed = true;
    this.active = null;
  }

  reset(): number {
    this.generation++;
    this.completed = false;
    return this.generation;
  }
}
