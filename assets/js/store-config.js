/* Connects the website to the REAP Store server (products, orders and the chat assistant).

   Leave "api" empty to keep the website working on its own, with the products written in
   farm-products.html and orders sent by WhatsApp.

   After you deploy the REAP Store server (see store/README.md), put its address here, for example:
     window.REAP_STORE = { api: "https://store.reapwestafrica.org" };
*/
window.REAP_STORE = { api: "" };
