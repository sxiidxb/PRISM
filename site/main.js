/* PRISM landing page: header border + mobile menu. */
(function () {
  'use strict';

  var nav = document.getElementById('nav');
  var links = document.getElementById('nav-links');
  var btn = nav ? nav.querySelector('.menu-btn') : null;

  if (nav) {
    var mark = function () {
      nav.classList.toggle('is-stuck', window.scrollY > 4);
    };
    mark();
    window.addEventListener('scroll', mark, { passive: true });
  }

  if (!nav || !links || !btn) return;

  function setOpen(open) {
    nav.dataset.open = open ? 'true' : 'false';
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  }

  btn.addEventListener('click', function () {
    setOpen(nav.dataset.open !== 'true');
  });

  links.addEventListener('click', function (event) {
    if (event.target.closest('a')) setOpen(false);
  });

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && nav.dataset.open === 'true') {
      setOpen(false);
      btn.focus();
    }
  });

  window.addEventListener('resize', function () {
    if (window.innerWidth > 860) setOpen(false);
  });
})();
