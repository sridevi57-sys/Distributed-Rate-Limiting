const express = require('express');
const router = express.Router();

router.get('/expensive', (req, res) => {
  res.json({
    message: 'This was an expensive operation!',
  });
});

module.exports = router;
