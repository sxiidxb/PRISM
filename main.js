/* PRISM landing page.
 *
 * Two jobs:
 *   1. header border and the mobile menu
 *   2. the custom-order builder, which turns the checked boxes into a single
 *      email draft addressed to the owner
 *
 * The order builder never sends anything. It writes a mailto: link and hands it
 * to the browser, so the message sits in the visitor's own mail app and they
 * press send. Everything is also shown in a box, so a visitor with no mail app
 * configured is not stuck.
 */
(function () {
  'use strict';

  var ORDER_EMAIL = 'sxxiii.editz@gmail.com';

  // ---------------------------------------------------------------- header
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

  if (nav && links && btn) {
    (function () {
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
  }

  // ----------------------------------------------------------- the order
  var builder = document.getElementById('order-builder');
  if (!builder) return;

  var sendBtn = document.getElementById('order-send');
  var fallback = document.getElementById('order-fallback');
  var copyBox = document.getElementById('order-copy');
  var copyBtn = document.getElementById('order-copy-btn');
  var copied = document.getElementById('order-copied');

  function field(name) {
    var el = builder.querySelector('[name="' + name + '"]');
    return el ? String(el.value || '').trim() : '';
  }

  function chosen() {
    return Array.prototype.slice
      .call(builder.querySelectorAll('input[name="build"]:checked'))
      .map(function (input) {
        return input.value;
      });
  }

  /** Read the form into one plain object. Called on every change. */
  function collect() {
    return {
      builds: chosen(),
      server: field('server') || '(not given)',
      size: field('size'),
      when: field('when'),
      branding: field('branding') || '(not given)',
      notes: field('notes') || '(none)',
    };
  }

  /**
   * The body of the email, as plain text.
   *
   * Written the way a person would write it, not as a form dump: a short
   * greeting, what they picked as a list, the details, then a closing line. The
   * owner should be able to reply without reformatting anything.
   */
  function body(order) {
    var lines = [];
    lines.push('Hi,');
    lines.push('');
    lines.push('I would like a custom PRISM bot for my server.');
    lines.push('');
    lines.push('What I need:');
    if (order.builds.length) {
      order.builds.forEach(function (entry) {
        lines.push('  - ' + entry);
      });
    } else {
      lines.push('  - (nothing ticked yet)');
    }
    lines.push('');
    lines.push('Server: ' + order.server);
    lines.push('Size: ' + order.size);
    lines.push('When I need it: ' + order.when);
    lines.push('Branding: ' + order.branding);
    lines.push('');
    lines.push('Anything else:');
    lines.push(order.notes);
    lines.push('');
    lines.push('Thanks.');

    return lines.join('\n');
  }

  function subject() {
    var server = field('server');
    return server ? 'PRISM custom order - ' + server : 'PRISM custom order';
  }

  /**
   * A mailto: link. Subjects and bodies are encoded with encodeURIComponent so
   * a server called "Bob's #1 spot" or a note with an ampersand cannot break the
   * link and open a blank message.
   */
  function mailtoLink() {
    var order = collect();
    return (
      'mailto:' +
      ORDER_EMAIL +
      '?subject=' +
      encodeURIComponent(subject()) +
      '&body=' +
      encodeURIComponent(body(order))
    );
  }

  /** Update the plain-text copy box, used when no mail app is set up. */
  function refreshCopy() {
    if (copyBox) copyBox.value = 'To: ' + ORDER_EMAIL + '\nSubject: ' + subject() + '\n\n' + body(collect());
  }

  builder.addEventListener('input', refreshCopy);
  builder.addEventListener('change', refreshCopy);
  refreshCopy();

  if (sendBtn) {
    sendBtn.addEventListener('click', function () {
      var order = collect();

      // Nothing ticked and no note is almost certainly a mistake. Say so
      // instead of opening an empty email the owner has to guess about.
      if (!order.builds.length && !field('notes')) {
        sendBtn.textContent = 'Pick at least one thing first';
        setTimeout(function () {
          sendBtn.textContent = 'Order via Email';
        }, 2600);
        return;
      }

      window.location.href = mailtoLink();

      // A browser with no mail handler does nothing at all when a mailto: is
      // followed. Showing the copy box after a moment covers that case without
      // blocking the mail app that did open.
      setTimeout(function () {
        refreshCopy();
        if (fallback) fallback.hidden = false;
      }, 1400);
    });
  }

  if (copyBtn && copyBox) {
    copyBtn.addEventListener('click', function () {
      copyBox.select();
      copyBox.setSelectionRange(0, copyBox.value.length);

      var done = function () {
        if (copied) {
          copied.hidden = false;
          setTimeout(function () {
            copied.hidden = true;
          }, 2200);
        }
      };

      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(copyBox.value).then(done, function () {
          document.execCommand('copy');
          done();
        });
      } else {
        document.execCommand('copy');
        done();
      }
    });
  }

  // Let other pages link straight to a pre-filled order: /#order?build=Source%20code
  // is overkill, so a simple hash of the form #order-custom is enough.
  if (window.location.hash === '#order-custom') {
    builder.scrollIntoView({ block: 'start' });
  }
})();
