// The top-level Wrangler configuration is the submitted site and its database, which stay as they
// were submitted. The code here is newer on every branch, so changing them takes an explicit
// opt-in for that one command. Everything else goes to the beta (`pnpm deploy:beta`).
if (process.env.FORMSCRIPT_DEPLOY_SUBMITTED !== "yes") {
  process.stderr.write(
    "This would change the submitted site or its database.\nUse pnpm deploy:beta to deploy the beta. If the owner wants the submitted site changed, set FORMSCRIPT_DEPLOY_SUBMITTED=yes for this one command.\n",
  );
  process.exit(1);
}
