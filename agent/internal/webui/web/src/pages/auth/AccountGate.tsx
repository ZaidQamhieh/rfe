import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { api } from '@/lib/api';

/**
 * Renders its children unless the health check reports accountsOn as false, then redirects to /pair.
 */
export function AccountGate({ children }: { children: ReactNode }) {
  const health = useQuery({ queryKey: ['health'], queryFn: api.health, staleTime: 60_000, retry: 1 });
  if (health.data?.accountsOn === false) return <Navigate to="/pair" replace />;
  return <>{children}</>;
}
