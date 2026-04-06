import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Posts",
  robots: { index: false, follow: false },
};

export default function PostsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
