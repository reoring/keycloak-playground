// Separate entry chunks keep the standalone proof lab's CSS and keys independent.
if (new URLSearchParams(location.search).get('lab') === 'dpop') {
  document.title = 'DPoP Lab · Keycloak Playground';
  void import('../pages-demo/main');
} else {
  void import('./main');
}
