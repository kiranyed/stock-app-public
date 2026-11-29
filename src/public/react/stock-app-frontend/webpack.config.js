const path = require('path');
const HtmlWebpackPlugin = require('html-webpack-plugin');
const webpack = require('webpack');

module.exports = {
  devtool: 'source-map',
  entry: './src/index.tsx',
  output: {
    filename: 'bundle.js',
    path: path.resolve(__dirname, 'dist'),
    clean: true,
  },
  resolve: {
    extensions: ['.ts', '.tsx', '.js', '.json'],
  },
  module: {
    rules: [
      {
        test: /\.s?css$/,
        use: [
          'style-loader',    // Injects CSS into the DOM
          'css-loader',      // Resolves CSS imports and URLs
          'sass-loader'      // Compiles SCSS to CSS
        ],
      },
      {
        test: /\.tsx?$/,
        use: 'ts-loader',
        exclude: /node_modules/,
      },
    ],
  },
  devServer: {
    static: {
      directory: path.join(__dirname, 'dist'),  // Updated from contentBase to static
    },
    client: {
      logging: 'none',
    },
    hot: true,
    open: true,
    port: 3000,
    // Loopback only, like the backend's LISTEN_HOST default: this server forwards /user/register
    // and /user/login, so on every interface it would hand them to the whole network. Not
    // 'localhost', which binds only the address it resolves to first (::1 on macOS); browsers
    // reach 127.0.0.1 as localhost too. DEV_SERVER_HOST=0.0.0.0 opens it to other machines.
    host: process.env.DEV_SERVER_HOST || '127.0.0.1',
    // allowedHosts stays at its default ('auto'): localhost, *.localhost and IP addresses. It
    // refuses any other Host, which is what stops DNS rebinding against this server and its
    // proxy. To open the dev server by a host name, list that name here, not 'all'.
    proxy: [
      {
        // only what the frontend calls (stock-app-api.ts): the REST API and sign-up/login.
        // Nothing else reaches the backend through here, /schwab-token included.
        context: ['/api/', '/user/'],
        // the backend listens on 127.0.0.1 and ::1 (LISTEN_HOST=localhost), so either works
        target: 'http://localhost:3001',
        changeOrigin: true,
        // marks proxied requests with X-Forwarded-*, so the backend's local-tools-only checks
        // (/schwab-token) would refuse them even if the context above grew to include it
        xfwd: true,
      }
  ],
  },
  plugins: [
    new HtmlWebpackPlugin({
      template: './src/index.html',
    })
  ]
};
