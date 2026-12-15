import type { ReactNode } from 'react';

export const metadata = {
  title: 'Safe Campaign Dialler API',
  description: 'Backend API for safe concurrent calling campaigns',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
