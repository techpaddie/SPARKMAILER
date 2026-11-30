import { z } from 'zod';

export function zodErrorMessage(error: z.ZodError): string {
  const flat = error.flatten();
  for (const [field, messages] of Object.entries(flat.fieldErrors)) {
    const text = messages?.find((message) => message.trim());
    if (text) return `${field}: ${text}`;
  }
  return flat.formErrors.find((message) => message.trim()) ?? 'Check the form and try again.';
}
