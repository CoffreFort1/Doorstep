import { CenterBox } from "@/components/Shell";

export default function SignedOut() {
  return (
    <CenterBox title="Please open your link again"
      sub="For your security, this device was signed out. Open the link in the email from your broker, and we’ll send you a new code.">
      <p className="muted">Can’t find the email? Call or text your broker and ask them to send a new link.</p>
    </CenterBox>
  );
}
