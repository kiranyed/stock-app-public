import BaseError from "./base-error";
import { StatusCodes } from "http-status-codes";

class Error403 extends BaseError {
  constructor(description = "Forbidden", statusCode = StatusCodes.FORBIDDEN, isOperational = true) {
    super(description, statusCode, isOperational);
  }
}

export default Error403;
