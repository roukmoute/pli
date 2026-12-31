import { ouvrirNavigateur } from "./navigateur.mjs";
import { verifierProtection } from "./protection.mjs";

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage();
  page.setDefaultTimeout(15000);
  console.log(JSON.stringify(await verifierProtection(page, process.argv[2])));
} finally {
  await navigateur.close();
}
