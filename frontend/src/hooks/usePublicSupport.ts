import { useQuery } from '@tanstack/react-query';
import { api } from '../services/api';

export type PublicSupport = {
  telegramSupportUrl: string | null;
  telegramHandle: string | null;
};

export function usePublicSupport() {
  return useQuery<PublicSupport>(
    ['public-support'],
    () => api.get('/public/support').then((r) => r.data),
    { retry: 1, staleTime: 30_000 }
  );
}
