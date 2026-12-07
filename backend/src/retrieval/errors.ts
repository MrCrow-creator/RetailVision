export class RetrievalError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public retryNotBefore?: string,
  ) {
    super(message);
  }
}
