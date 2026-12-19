(() => {
  const fileInput = document.getElementById("id_contents_images");
  const metadataInput = document.getElementById("id_contents_metadata");
  if (!fileInput || !metadataInput) return;

  const contentsList = document.createElement("div");
  contentsList.className = "pack-contents-list";
  const contentsStatus = document.createElement("p");
  contentsStatus.className = "pack-contents-status";
  contentsStatus.textContent = "Після вибору фото тут з’явиться список платівок.";
  fileInput.closest(".form-row").append(contentsStatus, contentsList);
  let previewUrls = [];

  function writeMetadata(rows) {
    metadataInput.value = JSON.stringify(rows.map(row => ({
      name: row.querySelector("[data-album-name]").value,
      artist: row.querySelector("[data-album-artist]").value
    })));
  }

  function renderSelectedFiles() {
    previewUrls.forEach(url => URL.revokeObjectURL(url));
    previewUrls = [];
    contentsList.replaceChildren();

    const files = Array.from(fileInput.files);
    contentsStatus.textContent = files.length
      ? `Вибрано фото: ${files.length}. Перевірте назву й заповніть виконавця для кожного.`
      : "Фото ще не вибрані.";

    files.forEach((file, index) => {
      const row = document.createElement("div");
      row.className = "pack-content-row";

      const preview = document.createElement("img");
      preview.className = "pack-content-preview";
      preview.alt = "";
      preview.src = URL.createObjectURL(file);
      previewUrls.push(preview.src);

      const fields = document.createElement("div");
      fields.className = "pack-content-fields";

      const nameLabel = document.createElement("label");
      nameLabel.textContent = `Назва альбому ${index + 1}`;
      const nameInput = document.createElement("input");
      nameInput.type = "text";
      nameInput.maxLength = 160;
      nameInput.required = true;
      nameInput.value = file.name.replace(/\.[^.]+$/, "");
      nameInput.dataset.albumName = "";
      nameLabel.appendChild(nameInput);

      const artistLabel = document.createElement("label");
      artistLabel.textContent = "Виконавець";
      const artistInput = document.createElement("input");
      artistInput.type = "text";
      artistInput.maxLength = 160;
      artistInput.required = true;
      artistInput.dataset.albumArtist = "";
      artistLabel.appendChild(artistInput);

      fields.append(nameLabel, artistLabel);
      row.append(preview, fields);
      contentsList.appendChild(row);
    });

    writeMetadata(Array.from(contentsList.children));
  }

  fileInput.addEventListener("change", renderSelectedFiles);
  contentsList.addEventListener("input", () => {
    writeMetadata(Array.from(contentsList.children));
  });
  fileInput.form.addEventListener("submit", () => {
    writeMetadata(Array.from(contentsList.children));
  });
})();
