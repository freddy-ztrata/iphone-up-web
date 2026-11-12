// iPhone UP — Meta Pixel (dataset "iPhone Up – CAPI")
// Código base + helpers de eventos. Se carga en las páginas públicas, no en admin ni emails.
(function (window, document) {
  var PIXEL_ID = "1510659157573218";

  if (!window.fbq) {
    !function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
    n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
    n.push=n;n.loaded=!0;n.version="2.0";n.queue=[];t=b.createElement(e);t.async=!0;
    t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,
    document,"script","https://connect.facebook.net/en_US/fbevents.js");
  }

  window.fbq("init", PIXEL_ID);
  window.fbq("track", "PageView");

  function track(event, params, options) {
    if (typeof window.fbq !== "function") return;
    if (options) window.fbq("track", event, params || {}, options);
    else window.fbq("track", event, params || {});
  }

  // content_ids usa el nombre del modelo porque es el identificador disponible
  // tanto en la ficha como en el carrito y en la orden (el contrato del carro
  // no incluye slug; no lo cambiamos).
  function contentIdFromItem(item) {
    if (!item) return null;
    if (item.model) return String(item.model);
    if (item.name) return String(item.name);
    if (item.phoneId != null) return String(item.phoneId);
    return null;
  }

  var lastViewKey = "";

  window.iPhoneUpPixel = {
    contentIdFromItem: contentIdFromItem,
    viewContent: function (payload) {
      var key = JSON.stringify([payload && payload.content_ids, payload && payload.value]);
      if (key === lastViewKey) return;
      lastViewKey = key;
      track("ViewContent", payload);
    },
    initiateCheckout: function (payload) {
      track("InitiateCheckout", payload);
    },
    purchase: function (payload, eventID) {
      var id = eventID != null ? String(eventID) : "";
      var storageKey = id ? "iphoneup_pixel_purchase_" + id : "";
      if (storageKey) {
        try { if (sessionStorage.getItem(storageKey)) return; } catch (err) {}
      }
      track("Purchase", payload, id ? { eventID: id } : undefined);
      if (storageKey) {
        try { sessionStorage.setItem(storageKey, "1"); } catch (err) {}
      }
    },
    contact: function () {
      track("Contact");
    },
  };

  function isContactUrl(url) {
    if (!url) return false;
    return /wa\.me|whatsapp\.com|api\.whatsapp\.com|instagram\.com/i.test(String(url));
  }

  document.addEventListener("click", function (e) {
    var node = e.target;
    if (!node) return;
    var a = node.closest ? node.closest("a[href]") : null;
    if (!a && node.nodeType === 3 && node.parentElement && node.parentElement.closest) {
      a = node.parentElement.closest("a[href]");
    }
    if (!a) return;
    if (isContactUrl(a.getAttribute("href"))) window.iPhoneUpPixel.contact();
  }, true);
})(window, document);
