import { GestionShell } from '@/components/GestionShell';

export default function GestionLayout({ children }: { children: React.ReactNode }) {
  return <GestionShell>{children}</GestionShell>;
}
