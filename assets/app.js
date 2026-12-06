// Клиентские мелочи: QR-галерея и вспомогательное.
/* global window, document */
(function () {
  const data = window.AR_DATA || { site: {}, items: [] };
  const root = (window.AR_ROOT || '').replace(/\/+$/, '');
  const url = (path) => `${root}/${String(path).replace(/^\/+/, '')}`;

  function svgToDataUrl(svg) {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  // Мини-генератор QR на основе уже сгенерированных SVG-файлов
  function renderGallery() {
    const grid = document.querySelector('#qr-grid');
    if (!grid) return;
    grid.innerHTML = '';
    for (const item of data.items) {
      const card = document.createElement('div');
      card.className = 'qr-card';
      card.innerHTML = `
        <img alt="QR-код: ${item.title}" src="${url(`qr/${encodeURIComponent(item.id)}.svg`)}" loading="lazy">
        <h3>${item.title}</h3>
        <code>${item.url}</code>
        <div class="row" style="justify-content:center">
          <a class="btn" href="${url(`qr/${encodeURIComponent(item.id)}.svg`)}" download="${item.id}.svg">SVG</a>
          <a class="btn btn-ghost" href="../${item.ar}">Проверить</a>
        </div>`;
      grid.appendChild(card);
    }
  }

  // Главная: карточки можно фильтровать по ссылке #cards
  function initHome() {
    const cards = document.querySelector('#cards');
    if (cards) cards.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  window.AR_QR = { renderGallery, svgToDataUrl };
})();
