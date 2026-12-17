import { WelcomeContent, welcomeMetadata } from "../welcome-content";

// Served for /welcome?lang=no: src/middleware.ts rewrites to this page and the
// address bar keeps /welcome?lang=no.
export const generateMetadata = welcomeMetadata;

export default function WelcomeNoPage() {
  return <WelcomeContent lang="no" />;
}
