export function mapClientError(err: unknown): { status: number; message: string } {
  const code =
    err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code ?? '') : '';

  if (code === 'P2021') {
    return {
      status: 500,
      message: 'The database is missing a table required to save SMTP servers. Restart the API and try again.',
    };
  }
  if (code === 'P2022') {
    return {
      status: 500,
      message: 'The database is missing a column required to save SMTP servers. Restart the API and try again.',
    };
  }
  if (code === 'P2003') {
    return {
      status: 400,
      message: 'This SMTP server could not be saved because the account was not found. Sign in again.',
    };
  }
  if (code === 'P2002') {
    return {
      status: 409,
      message: 'An SMTP server with these details already exists.',
    };
  }
  if (err instanceof Error && /invalid key length/i.test(err.message)) {
    return {
      status: 500,
      message:
        'The server could not encrypt the SMTP password. Keep ENCRYPTION_KEY as the same 64-character value and restart the API.',
    };
  }
  return { status: 500, message: 'Internal server error' };
}
