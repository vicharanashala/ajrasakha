// Allow HTML Publisher verification reports (inline CSS & interactive JS filters) to render cleanly in Jenkins UI.
System.setProperty(
  "hudson.model.DirectoryBrowserSupport.CSP",
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:;"
)
