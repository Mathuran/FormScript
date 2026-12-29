import { createFileRoute } from "@tanstack/react-router";
import { PublicPage, Section } from "../components/PublicPage";
import { getSiteInfo } from "../server/site";

export const Route = createFileRoute("/privacy")({
  loader: () => getSiteInfo(),
  head: () => ({ meta: [{ title: "Privacy policy · FormScript" }] }),
  component: Privacy,
});

const list = "list-disc space-y-1 pl-6";

function Privacy() {
  const { origin, supportEmail } = Route.useLoaderData();
  return (
    <PublicPage title="Privacy policy">
      <p className="text-muted text-sm">Last updated December 16, 2026.</p>
      <p>
        This policy covers FormScript at {origin}, including its website, the FormScript Studio, its
        MCP server for AI apps such as Claude and ChatGPT, its HTTP API and the formscript command
        line tool.
      </p>

      <Section title="What we collect">
        <ul className={list}>
          <li>Your account: name, email address and a hash of your password.</li>
          <li>
            Your models: their files, every saved version, who or what saved each one (the Studio,
            an AI app or an API key), titles, and the prompts you typed in the Studio.
          </li>
          <li>
            Connections: the AI apps you approve and the API keys you make, with when each was last
            used. We store tokens and keys only as needed to check them.
          </li>
          <li>
            Usage counts: how many compiles and AI requests you make each month, to apply limits.
          </li>
          <li>
            Sign-in data: session records with IP address and browser, and IP addresses counted for
            rate limiting.
          </li>
        </ul>
        <p>
          We do not collect payment details, precise location, contacts or health data, and we do
          not use advertising or third-party tracking. The only cookie is your sign-in session.
        </p>
      </Section>

      <Section title="How we use it">
        <p>
          Only to run FormScript: to sign you in, store and compile your models, show their history,
          let AI apps you connect read and edit them, enforce limits and keep the service secure. We
          do not sell your data or use it to train AI models.
        </p>
      </Section>

      <Section title="Who else handles it">
        <ul className={list}>
          <li>
            Cloudflare hosts FormScript, its database (D1), file storage (R2) and the containers
            that compile models.
          </li>
          <li>
            When you use the Studio's AI prompt, your prompt and the model's code go to OpenRouter,
            which passes them to an AI model provider to write the new code.
          </li>
          <li>
            AI apps you connect, such as Claude or ChatGPT, receive the model data their tools
            request, under their own privacy policies. You can disconnect any of them in Settings.
          </li>
          <li>
            Models you make unlisted can be seen by anyone with the link, and public models also
            appear in the gallery with your name. Models are private unless you share them.
          </li>
        </ul>
      </Section>

      <Section title="How long we keep it">
        <ul className={list}>
          <li>Your account and models: until you delete them.</li>
          <li>Download links: one hour. The exported files are deleted within a day.</li>
          <li>Gallery pictures: while the model is public.</li>
          <li>Sessions: until they expire or you sign out.</li>
        </ul>
      </Section>

      <Section title="Your choices">
        <ul className={list}>
          <li>Delete a model from the dashboard, with all its versions.</li>
          <li>Disconnect an AI app or delete an API key in Settings. It loses access at once.</li>
          <li>
            Delete your account in Settings. Your models, versions, keys and connections are deleted
            at once and cannot be recovered.
          </li>
          <li>
            Ask us for a copy of your data, or anything else about this policy, at the address
            below.
          </li>
        </ul>
      </Section>

      <Section title="Children">
        <p>FormScript is not for children under 13, and we do not knowingly collect their data.</p>
      </Section>

      <Section title="Contact">
        <p>
          {supportEmail ? (
            <a href={`mailto:${supportEmail}`} className="link">
              {supportEmail}
            </a>
          ) : (
            "Contact the operator of this FormScript site."
          )}
        </p>
      </Section>
    </PublicPage>
  );
}
