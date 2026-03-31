import type { Metadata } from 'next';
import './globals.css';
import { Sidebar }       from '@/components/ui/sidebar';
import { Providers }     from './providers';

export const metadata: Metadata = {
  title:       'FinAI — Trading Platform',
  description: 'Multi-agent algorithmic trading platform',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="bg-[#080d18] text-slate-100 antialiased">
        <Providers>
          <div className="flex h-screen overflow-hidden">
            <Sidebar />
            <main className="flex-1 overflow-y-auto p-6">
              {children}
            </main>
          </div>
        </Providers>
      </body>
    </html>
  );
}
