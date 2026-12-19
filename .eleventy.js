module.exports = function (eleventyConfig) {
  eleventyConfig.addPassthroughCopy("assets");
  eleventyConfig.addPassthroughCopy("styles.css");
  eleventyConfig.addPassthroughCopy("script.js");
  eleventyConfig.addPassthroughCopy("search.js");
  eleventyConfig.addPassthroughCopy("CNAME");
  eleventyConfig.addPassthroughCopy("robots.txt");

  // Favicon, touch icons, and resized avatar variants are generated from
  // assets/avatar.png at build time (see scripts/generate-images.mjs).
  eleventyConfig.on("eleventy.after", async ({ dir }) => {
    const { generateImages } = await import("./scripts/generate-images.mjs");
    await generateImages(dir.output);
  });

  eleventyConfig.addCollection("posts", collectionApi => {
    return collectionApi
      .getFilteredByGlob("posts/*.md")
      .sort((a, b) => b.date - a.date);
  });

  eleventyConfig.addCollection("recentPosts", collectionApi => {
    return collectionApi
      .getFilteredByGlob("posts/*.md")
      .sort((a, b) => b.date - a.date)
      .slice(0, 5);
  });

  eleventyConfig.addCollection("apps", collectionApi => {
    return collectionApi
      .getFilteredByGlob("apps/*.html")
      .sort((a, b) => a.data.title.localeCompare(b.data.title));
  });

  eleventyConfig.addFilter("readableDate", date => {
    return new Intl.DateTimeFormat("en", {
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "UTC"
    }).format(date);
  });

  return {
    dir: {
      input: ".",
      output: "_site",
      includes: "_includes"
    },
    markdownTemplateEngine: "njk",
    htmlTemplateEngine: "njk",
    dataTemplateEngine: "njk"
  };
};
