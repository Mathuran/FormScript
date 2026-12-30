import { Link, createFileRoute } from "@tanstack/react-router";
import { PublicPage, Section } from "../components/PublicPage";
import { getSiteInfo } from "../server/site";

export const Route = createFileRoute("/docs")({
  loader: () => getSiteInfo(),
  head: () => ({ meta: [{ title: "Use FormScript from AI apps · FormScript" }] }),
  component: Docs,
});

const list = "list-disc space-y-1 pl-6";

const TOOLS: Array<[string, string]> = [
  ["list_models", "Lists your models."],
  ["create_model", "Makes a model in OpenSCAD or build123d (Python) and compiles it."],
  ["read_file", "Reads a model's files and its slider parameters."],
  ["edit_file", "Changes a file. Saves a version, compiles it and returns errors and a picture."],
  ["set_params", "Sets slider values without touching the code."],
  ["render", "Pictures of the model from the front, top, right or a corner."],
  ["inspect", "Size, volume, triangle count and whether the mesh is watertight."],
  [
    "measure",
    "Hole diameters and depths, spacing, wall thickness and other distances, in millimetres.",
  ],
  ["stress_test", "Estimates how far a part bends under a load and how close it is to breaking."],
  ["history, diff_versions, revert", "Browse versions, compare them and go back."],
  ["check_printability", "Finds what would go wrong on a 3D printer, and where."],
  ["set_build_plan, show_build_plan", "Build steps in 3D, print files and a shopping list."],
  ["export", "A one-hour download link for 3MF or STL, or STEP for build123d models."],
  ["show_model", "An interactive 3D view with sliders, in apps that show MCP Apps."],
  ["share_model, search_gallery, fork_model", "Share a model, find public ones and copy one."],
];

function Docs() {
  const { mcpUrl, supportEmail } = Route.useLoaderData();
  return (
    <PublicPage title="Use FormScript from AI apps">
      <p>
        FormScript is a parametric CAD workspace. Connect it to an AI app and ask for a part in
        plain words: the app writes the model's code, FormScript compiles it on the server and sends
        back errors, measurements and pictures, and every change is a version you can undo. Models
        open in the FormScript Studio, where you can tune them with sliders and download STL or STEP
        files for printing or other CAD tools.
      </p>

      <Section title="Connect">
        <p>
          The MCP server address is <code className="break-all">{mcpUrl}</code>. You sign in with
          your FormScript account and approve the app; it can then read, create and edit your
          models, and read models others have shared. Every change it saves is labelled with the
          app&apos;s name.
        </p>
        <ul className={list}>
          <li>
            Claude: Settings, Connectors, Add custom connector, then paste the address. It works in
            the Claude apps for phones too.
          </li>
          <li>
            ChatGPT: add it as an app in Settings, Apps, with developer mode, then paste the
            address.
          </li>
          <li>Other MCP clients: add a remote server with this address. Sign-in uses OAuth.</li>
        </ul>
        <p>
          To disconnect an app, open{" "}
          <Link to="/settings" className="link">
            Settings
          </Link>{" "}
          and press Disconnect. It loses access at once.
        </p>
      </Section>

      <Section title="Things to ask">
        <ul className={list}>
          <li>&ldquo;Make a wall bracket for a 25 mm pipe with two screw holes.&rdquo;</li>
          <li>&ldquo;Show me my bracket and let me adjust it.&rdquo;</li>
          <li>
            &ldquo;Will this print on my Bambu A1 mini? Fix it if not, then export a 3MF.&rdquo;
          </li>
          <li>&ldquo;Build a filleted enclosure in build123d and give me a STEP file.&rdquo;</li>
        </ul>
      </Section>

      <Section title="Tools">
        <dl className="space-y-2">
          {TOOLS.map(([name, description]) => (
            <div key={name}>
              <dt className="font-mono text-sm">{name}</dt>
              <dd className="text-muted">{description}</dd>
            </div>
          ))}
        </dl>
      </Section>

      <Section title="Limits">
        <p>
          A compile may run 60 seconds. Each account gets 120 server compiles an hour, a model can
          have 20 files of up to 60,000 characters, and download links last an hour.
        </p>
      </Section>

      <Section title="Help">
        <p>
          See the{" "}
          <Link to="/privacy" className="link">
            privacy policy
          </Link>
          {supportEmail ? (
            <>
              , or write to{" "}
              <a href={`mailto:${supportEmail}`} className="link">
                {supportEmail}
              </a>
            </>
          ) : null}
          .
        </p>
      </Section>
    </PublicPage>
  );
}
