(() => {
  // Pointer motion is decorative. The SVG has a complete resting pose without JS.
  const effort = document.querySelector(".art .effort");
  const motion = matchMedia("(prefers-reduced-motion: no-preference)");
  let frame = 0;

  function follow(event) {
    if (event.pointerType === "touch") return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      effort.style.setProperty("--x", 2 * event.clientX / innerWidth - 1);
      effort.style.setProperty("--y", 2 * event.clientY / innerHeight - 1);
    });
  }

  function settle() {
    cancelAnimationFrame(frame);
    effort.style.removeProperty("--x");
    effort.style.removeProperty("--y");
  }

  function updateMotion() {
    if (motion.matches) {
      window.addEventListener("pointermove", follow);
      document.documentElement.addEventListener("pointerleave", settle);
      window.addEventListener("blur", settle);
    } else {
      window.removeEventListener("pointermove", follow);
      document.documentElement.removeEventListener("pointerleave", settle);
      window.removeEventListener("blur", settle);
      settle();
    }
  }

  motion.addEventListener("change", updateMotion);
  updateMotion();
})();
