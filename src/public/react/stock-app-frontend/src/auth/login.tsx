import React from "react";
import { useState } from "react";
import { StockAppAPI } from "../shared/utilities/stock-app-api";
import "./login.scss";
import { IUser } from "../shared/types";
import { getMessageFromError } from "../shared/toast-util";

async function loginUser(credentials: IUser) {
  return StockAppAPI.login(credentials.username, credentials.password);
}

export default function Login({
  setToken,
}: {
  setToken: (userToken: { token: string }) => void;
}) {
  const [username1, setUserName1] = useState("");
  const [password1, setPassword1] = useState("");

  const [username2, setUserName2] = useState("");
  const [password2, setPassword2] = useState("");
  const [error, setError] = useState("");
  const [registerError, setRegisterError] = useState("");
  const [registered, setRegistered] = useState("");

  const handleLogin = async (e: { preventDefault: () => void }) => {
    e.preventDefault();
    try {
      const data = await loginUser({
        username: username1,
        password: password1,
      });
      setToken(data);
    } catch (error) {
      setError(getMessageFromError(error));
    }
  };

  const handleRegister = async (e: { preventDefault: () => void }) => {
    e.preventDefault();
    setRegisterError("");
    setRegistered("");
    if (!username2 || !password2) {
      setRegisterError("Enter a username and a password");
      return;
    }
    try {
      // resolves with the response body; any failure, such as 403 when sign-up is closed, rejects
      await StockAppAPI.register({ username: username2, password: password2 });
      setRegistered(`User ${username2} created. Log in above.`);
    } catch (err) {
      // e.g. "This install already has its user, so sign-up is closed. Log in instead."
      setRegisterError(getMessageFromError(err));
    }
  };

  return (
    <div className="login-wrapper">
      <h1>Please Log In</h1>
      <form onSubmit={handleLogin} className="login-form">
        <div className="form-group">
          <p>Username</p>
          <input
            type="text"
            onChange={(e) => setUserName1(e.target.value)}
            className="input-field"
          />
        </div>
        <div className="form-group">
          <p>Password</p>
          <input
            type="password"
            onChange={(e) => setPassword1(e.target.value)}
            className="input-field"
          />
        </div>
        <button type="submit" className="button login-button">
          Submit
        </button>
        <label className="error-message">{error}</label>
      </form>

      <br />
      <br />
      <br />

      <h2>New user? Register</h2>
      <form onSubmit={handleRegister} className="register-form">
        <div className="form-group">
          <p>Username</p>
          <input
            type="text"
            onChange={(e) => setUserName2(e.target.value)}
            className="input-field"
          />
        </div>
        <div className="form-group">
          <p>Password</p>
          <input
            type="password"
            onChange={(e) => setPassword2(e.target.value)}
            className="input-field"
          />
        </div>
        <button type="submit" className="button register-button">
          Submit
        </button>
        <label className="error-message" role="alert">
          {registerError}
        </label>
        {registered && <p role="status">{registered}</p>}
      </form>
    </div>
  );
}
