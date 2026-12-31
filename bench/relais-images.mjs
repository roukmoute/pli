import assert from "node:assert/strict";

// Le relais de production refuse les adresses de boucle locale. Le témoin
// ne répond qu’aux références autorisées et ne suit jamais une URL du mail.
export async function relayer(page, temoin, chemins) {
  await page.route("**/api/v1/messages/*/remote-images/*", async (route) => {
    const requete = route.request();
    assert.equal(requete.method(), "POST");
    assert.equal(requete.postData(), "null");
    const numero = new URL(requete.url()).pathname.split("/").at(-1);
    const chemin = chemins[numero];
    assert(chemin, "Référence distante inattendue");
    const port = temoin.address().port;
    const response = await page.request.get(`http://127.0.0.1:${port}/${chemin}`);
    await route.fulfill({ response });
  });
}
